import { DurableObject } from "cloudflare:workers";

import {
  closeRoomInDb,
  getRoomParticipants,
  getRoomRecord,
  joinRoom,
  leaveRoomParticipant,
  setRoomAdmin,
  toRoomSummary,
  type JoinRoomResult,
  type RoomRecord,
} from "./store";
import type {
  ChatMessage,
  QualityPolicy,
  RoomParticipant,
  RoomParticipantPresence,
} from "./types";

const ROOM_ID_KEY = "roomId";
const PENDING_LEAVES_KEY = "pendingLeaves";
const IDLE_CLOSE_AT_KEY = "idleCloseAt";

const RECONNECT_GRACE_MS = 15_000;
const PENDING_ROOM_TTL_MS = 10 * 60 * 1000;
const MAX_RECENT_MESSAGES = 100;
const MAX_MESSAGE_BYTES = 32 * 1024;
const MAX_CHAT_LENGTH = 2000;
const CHAT_RATE_LIMIT_PER_SECOND = 5;

const CLOSE_CODE_ADMIN_CLOSED = 4001;
const CLOSE_CODE_EMPTY = 4002;
const CLOSE_CODE_LEFT = 4003;
const CLOSE_CODE_UNAUTHORIZED = 4004;
const CLOSE_CODE_REPLACED = 4005;

interface ConnectionAttachment {
  userId: string;
  email: string;
  roomId: string;
  connectionId: string;
  relay: boolean;
  intentional?: boolean;
}

type PendingLeaves = Record<string, number>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readAttachment(ws: WebSocket): ConnectionAttachment | null {
  try {
    const attachment = ws.deserializeAttachment();
    if (!isRecord(attachment)) return null;
    if (
      typeof attachment.userId !== "string" ||
      typeof attachment.email !== "string" ||
      typeof attachment.roomId !== "string" ||
      typeof attachment.connectionId !== "string"
    ) {
      return null;
    }
    return {
      userId: attachment.userId,
      email: attachment.email,
      roomId: attachment.roomId,
      connectionId: attachment.connectionId,
      relay: attachment.relay === true,
      intentional: attachment.intentional === true,
    };
  } catch {
    return null;
  }
}

export class CallRoom extends DurableObject<Env> {
  private roomId: string | null = null;
  private room: RoomRecord | null = null;
  private participants: RoomParticipant[] = [];
  private recentMessages: ChatMessage[] = [];
  private loaded = false;
  private chatTimes = new Map<string, number[]>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/internal/init") {
      return await this.handleInit(request);
    }
    if (url.pathname === "/internal/join") {
      return await this.handleInternalJoin(request);
    }
    if (url.pathname === "/ws") {
      return await this.handleWebSocket(request);
    }
    return new Response("Not Found", { status: 404 });
  }

  async webSocketMessage(
    ws: WebSocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    const meta = readAttachment(ws);
    if (!meta) {
      this.closeSocket(ws, CLOSE_CODE_UNAUTHORIZED, "Unauthorized", null);
      return;
    }
    if (typeof message !== "string") {
      this.sendError(ws, "INVALID_MESSAGE", "仅支持文本消息");
      return;
    }
    if (new TextEncoder().encode(message).byteLength > MAX_MESSAGE_BYTES) {
      this.sendError(ws, "INVALID_MESSAGE", "消息过大");
      return;
    }

    await this.ensureRoom(meta.roomId);
    if (!this.room || this.room.status !== "active") {
      this.sendError(ws, "ROOM_CLOSED", "房间已关闭");
      this.closeSocket(ws, CLOSE_CODE_ADMIN_CLOSED, "Room closed", meta);
      return;
    }

    const participant = this.participants.find(
      (item) => item.userId === meta.userId,
    );
    if (!participant) {
      this.sendError(ws, "NOT_PARTICIPANT", "尚未加入房间");
      this.closeSocket(ws, CLOSE_CODE_UNAUTHORIZED, "Not participant", meta);
      return;
    }

    let payload: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(message);
      if (!isRecord(parsed)) throw new Error("not an object");
      payload = parsed;
    } catch {
      this.sendError(ws, "INVALID_MESSAGE", "消息格式无效");
      return;
    }

    const type = payload.type;
    switch (type) {
      case "chat":
        this.handleChat(ws, meta, payload);
        break;
      case "signal":
        this.handleSignal(ws, meta, payload);
        break;
      case "media-state":
        this.handleMediaState(ws, meta, payload);
        break;
      case "relay-state":
        this.handleRelayState(ws, meta, payload);
        break;
      case "set-admin":
        await this.handleSetAdmin(ws, meta, payload);
        break;
      case "close-room":
        await this.handleCloseRoom(ws, meta);
        break;
      case "leave":
        await this.handleLeave(ws, meta);
        break;
      case "ping":
        this.sendJson(ws, { type: "pong", ts: payload.ts ?? null });
        break;
      default:
        this.sendError(ws, "INVALID_MESSAGE", "未知消息类型");
        break;
    }
  }

  async webSocketClose(
    ws: WebSocket,
    _code: number,
    _reason: string,
    _wasClean: boolean,
  ): Promise<void> {
    const meta = readAttachment(ws);
    if (!meta || meta.intentional) return;

    await this.ensureRoom(meta.roomId);
    if (!this.room || this.room.status !== "active") return;
    if (!this.participants.some((item) => item.userId === meta.userId)) {
      return;
    }
    if (this.hasOpenSocketFor(meta.userId, ws)) return;

    const pending = await this.getPendingLeaves();
    pending[meta.userId] = Date.now() + RECONNECT_GRACE_MS;
    await this.ctx.storage.put(PENDING_LEAVES_KEY, pending);
    await this.scheduleNextAlarm();
  }

  async webSocketError(ws: WebSocket, error: unknown): Promise<void> {
    const meta = readAttachment(ws);
    console.error("CallRoom WebSocket error", {
      userId: meta?.userId,
      error: error instanceof Error ? error.message : error,
    });
  }

  async alarm(): Promise<void> {
    const loaded = await this.ensureLoaded();
    if (!loaded || !this.roomId) return;

    const now = Date.now();
    const pending = await this.getPendingLeaves();
    let pendingChanged = false;

    for (const [userId, deadline] of Object.entries(pending)) {
      if (deadline > now) continue;
      delete pending[userId];
      pendingChanged = true;

      if (this.hasOpenSocketFor(userId)) continue;

      await this.processParticipantLeave(
        userId,
        "timeout",
        new Date(now).toISOString(),
      );
      if (!this.room || this.room.status !== "active") {
        return;
      }
    }

    if (pendingChanged) {
      if (Object.keys(pending).length === 0) {
        await this.ctx.storage.delete(PENDING_LEAVES_KEY);
      } else {
        await this.ctx.storage.put(PENDING_LEAVES_KEY, pending);
      }
    }

    const idleAt = await this.ctx.storage.get<number>(IDLE_CLOSE_AT_KEY);
    if (idleAt != null && idleAt <= now) {
      await this.ctx.storage.delete(IDLE_CLOSE_AT_KEY);
      if (this.ctx.getWebSockets().length === 0 && this.room) {
        await this.closeRoomInternal("expired", null);
        return;
      }
    }

    if (
      this.ctx.getWebSockets().length === 0 &&
      Object.keys(pending).length === 0 &&
      this.room &&
      this.room.status === "active" &&
      this.isIdleExpired(now)
    ) {
      await this.closeRoomInternal("expired", null);
      return;
    }

    await this.scheduleNextAlarm();
  }

  private async handleInit(request: Request): Promise<Response> {
    const body = await this.parseJsonBody(request);
    const roomId = body?.roomId;
    if (typeof roomId !== "string" || !roomId) {
      return Response.json(
        { code: "BAD_REQUEST", error: "Missing roomId" },
        { status: 400 },
      );
    }
    await this.ensureRoom(roomId);
    if (!this.room) {
      return Response.json(
        { code: "ROOM_NOT_FOUND", error: "房间不存在" },
        { status: 404 },
      );
    }
    await this.initializeIdleDeadline();
    return Response.json({ ok: true });
  }

  private async handleInternalJoin(request: Request): Promise<Response> {
    const body = await this.parseJsonBody(request);
    const roomId = body?.roomId;
    const userId = body?.userId;
    const email = body?.email;
    if (
      typeof roomId !== "string" ||
      !roomId ||
      typeof userId !== "string" ||
      !userId ||
      typeof email !== "string" ||
      !email
    ) {
      return Response.json(
        { code: "BAD_REQUEST", error: "Invalid join payload" },
        { status: 400 },
      );
    }

    await this.ensureRoom(roomId);
    const result: JoinRoomResult = await joinRoom(this.env.ROOM_DB, {
      roomId,
      userId,
      email,
    });

    if (
      result.ok &&
      this.roomId === roomId
    ) {
      this.room = await getRoomRecord(this.env.ROOM_DB, roomId);
      this.participants = result.participants;
      this.loaded = true;
    }

    return Response.json(result);
  }

  private async handleWebSocket(request: Request): Promise<Response> {
    const roomId = request.headers.get("x-room-id");
    const userId = request.headers.get("x-room-user-id");
    const email = request.headers.get("x-room-user-email");
    if (!roomId || !userId || !email) {
      return Response.json(
        { code: "BAD_REQUEST", error: "Missing trusted identity headers" },
        { status: 400 },
      );
    }
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return Response.json(
        { code: "UPGRADE_REQUIRED", error: "Expected WebSocket upgrade" },
        { status: 426 },
      );
    }

    await this.ensureRoom(roomId);
    if (!this.room) {
      return Response.json(
        { code: "ROOM_NOT_FOUND", error: "房间不存在" },
        { status: 404 },
      );
    }
    if (this.room.status !== "active") {
      return Response.json(
        { code: "ROOM_CLOSED", error: "房间已关闭" },
        { status: 409 },
      );
    }

    let participant = this.participants.find(
      (item) => item.userId === userId,
    );
    if (!participant) {
      await this.ensureLoaded(true);
      participant = this.participants.find((item) => item.userId === userId);
    }
    if (!participant) {
      return Response.json(
        { code: "NOT_PARTICIPANT", error: "请先加入房间" },
        { status: 403 },
      );
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    for (const existing of this.ctx.getWebSockets()) {
      const existingMeta = readAttachment(existing);
      if (existingMeta && existingMeta.userId === userId) {
        existing.serializeAttachment({
          ...existingMeta,
          intentional: true,
        } satisfies ConnectionAttachment);
        try {
          existing.close(CLOSE_CODE_REPLACED, "Replaced by a new connection");
        } catch {
          // Ignore sockets that are already closing.
        }
      }
    }

    this.ctx.acceptWebSocket(server);
    const attachment: ConnectionAttachment = {
      userId,
      email: participant.email,
      roomId,
      connectionId: crypto.randomUUID(),
      relay: false,
    };
    server.serializeAttachment(attachment);

    await this.clearPendingLeave(userId);

    const selfWithPresence = this.withPresence(participant);
    this.sendJson(server, {
      type: "room-state",
      room: toRoomSummary(this.room),
      self: selfWithPresence,
      participants: this.participantsWithPresence(),
      recentMessages: [...this.recentMessages],
    });
    this.broadcast(
      { type: "participant-joined", participant: selfWithPresence },
      server,
    );
    this.broadcastQualityPolicy();

    return new Response(null, {
      status: 101,
      webSocket: client,
    });
  }

  private handleChat(
    ws: WebSocket,
    meta: ConnectionAttachment,
    payload: Record<string, unknown>,
  ): void {
    const rawText = payload.text;
    if (typeof rawText !== "string") {
      this.sendError(ws, "INVALID_MESSAGE", "聊天内容格式无效");
      return;
    }
    const text = rawText.trim();
    if (!text) return;
    if (text.length > MAX_CHAT_LENGTH) {
      this.sendError(ws, "INVALID_MESSAGE", "聊天内容过长");
      return;
    }

    const now = Date.now();
    const history = (this.chatTimes.get(meta.userId) ?? []).filter(
      (time) => now - time < 1000,
    );
    if (history.length >= CHAT_RATE_LIMIT_PER_SECOND) {
      this.sendError(ws, "RATE_LIMITED", "发送过于频繁，请稍后再试");
      return;
    }
    history.push(now);
    this.chatTimes.set(meta.userId, history);

    const message: ChatMessage = {
      id: crypto.randomUUID(),
      fromUserId: meta.userId,
      fromEmail: meta.email,
      text,
      sentAt: new Date(now).toISOString(),
    };
    this.recentMessages.push(message);
    if (this.recentMessages.length > MAX_RECENT_MESSAGES) {
      this.recentMessages.splice(
        0,
        this.recentMessages.length - MAX_RECENT_MESSAGES,
      );
    }
    this.broadcast({ type: "chat", message });
  }

  private handleSignal(
    ws: WebSocket,
    meta: ConnectionAttachment,
    payload: Record<string, unknown>,
  ): void {
    const to = payload.to;
    const data = payload.data;
    if (typeof to !== "string" || !to || !isRecord(data)) {
      this.sendError(ws, "INVALID_MESSAGE", "信令格式无效");
      return;
    }
    const kind = data.kind;
    if (
      kind !== "offer" &&
      kind !== "answer" &&
      kind !== "ice-candidate"
    ) {
      this.sendError(ws, "INVALID_MESSAGE", "未知信令类型");
      return;
    }
    if (!this.participants.some((item) => item.userId === to)) {
      this.sendError(ws, "TARGET_NOT_FOUND", "目标成员不存在");
      return;
    }

    let delivered = false;
    for (const socket of this.ctx.getWebSockets()) {
      const socketMeta = readAttachment(socket);
      if (socketMeta?.userId !== to) continue;
      this.sendJson(socket, {
        type: "signal",
        from: meta.userId,
        data,
      });
      delivered = true;
    }
    if (!delivered) {
      this.sendError(ws, "TARGET_NOT_FOUND", "目标成员不在线");
    }
  }

  private handleMediaState(
    ws: WebSocket,
    meta: ConnectionAttachment,
    payload: Record<string, unknown>,
  ): void {
    this.broadcast(
      {
        type: "media-state",
        from: meta.userId,
        camera: Boolean(payload.camera),
        microphone: Boolean(payload.microphone),
      },
      ws,
    );
  }

  private handleRelayState(
    ws: WebSocket,
    meta: ConnectionAttachment,
    payload: Record<string, unknown>,
  ): void {
    ws.serializeAttachment({
      ...meta,
      relay: Boolean(payload.relay),
    } satisfies ConnectionAttachment);
    this.broadcastQualityPolicy();
  }

  private async handleSetAdmin(
    ws: WebSocket,
    meta: ConnectionAttachment,
    payload: Record<string, unknown>,
  ): Promise<void> {
    if (!this.room || this.room.adminUserId !== meta.userId) {
      this.sendError(ws, "FORBIDDEN", "只有管理员可以指定新管理员");
      return;
    }
    const targetUserId = payload.userId;
    if (typeof targetUserId !== "string" || !targetUserId) {
      this.sendError(ws, "INVALID_MESSAGE", "目标成员无效");
      return;
    }
    if (!this.participants.some((item) => item.userId === targetUserId)) {
      this.sendError(ws, "TARGET_NOT_FOUND", "目标成员不存在");
      return;
    }
    if (targetUserId === meta.userId) return;

    await setRoomAdmin(this.env.ROOM_DB, this.room.id, targetUserId);
    this.room = (await getRoomRecord(this.env.ROOM_DB, this.room.id)) ?? this.room;
    this.participants = await getRoomParticipants(
      this.env.ROOM_DB,
      this.room.id,
    );
    this.broadcast({
      type: "admin-changed",
      adminUserId: targetUserId,
      participants: this.participantsWithPresence(),
    });
  }

  private async handleCloseRoom(
    ws: WebSocket,
    meta: ConnectionAttachment,
  ): Promise<void> {
    if (!this.room || this.room.adminUserId !== meta.userId) {
      this.sendError(ws, "FORBIDDEN", "只有管理员可以关闭房间");
      return;
    }
    await this.closeRoomInternal("admin-closed", meta.userId);
  }

  private async handleLeave(
    ws: WebSocket,
    meta: ConnectionAttachment,
  ): Promise<void> {
    ws.serializeAttachment({
      ...meta,
      intentional: true,
    } satisfies ConnectionAttachment);
    await this.removePendingLeaveForUser(meta.userId);

    const leftAt = new Date().toISOString();
    const onlineUserIds = this.getOnlineUserIds(ws);
    const result = await leaveRoomParticipant(
      this.env.ROOM_DB,
      meta.roomId,
      meta.userId,
      leftAt,
      onlineUserIds,
    );
    if (result) {
      this.room = result.room;
      this.participants = result.participants;

      if (!result.roomClosed) {
        this.broadcast(
          {
            type: "participant-left",
            userId: meta.userId,
            reason: "left",
            ...(result.newAdminUserId
              ? { newAdminUserId: result.newAdminUserId }
              : {}),
          },
          ws,
        );
        if (result.newAdminUserId) {
          this.broadcast(
            {
              type: "admin-changed",
              adminUserId: result.newAdminUserId,
              participants: this.participantsWithPresence(),
            },
            ws,
          );
        }
        this.broadcastQualityPolicy(ws);
      } else {
        this.broadcast(
          {
            type: "room-closed",
            reason: "empty",
            closedBy: null,
            closedAt: leftAt,
          },
          ws,
        );
        for (const socket of this.ctx.getWebSockets()) {
          if (socket === ws) continue;
          const socketMeta = readAttachment(socket);
          if (socketMeta) {
            socket.serializeAttachment({
              ...socketMeta,
              intentional: true,
            } satisfies ConnectionAttachment);
          }
          try {
            socket.close(CLOSE_CODE_EMPTY, "Room closed");
          } catch {
            // Ignore already-closed sockets.
          }
        }
      }
    }

    try {
      ws.close(CLOSE_CODE_LEFT, "Left room");
    } catch {
      // Ignore already-closed sockets.
    }

    if (result?.roomClosed) {
      await this.clearStoredState();
      return;
    }

    if (
      result &&
      this.room &&
      this.room.status === "active" &&
      this.ctx.getWebSockets().filter((socket) => socket !== ws).length === 0 &&
      this.isIdleExpired(Date.now())
    ) {
      await this.closeRoomInternal("expired", null);
    }
  }

  private async processParticipantLeave(
    userId: string,
    reason: "left" | "timeout" | "kicked",
    leftAt: string,
  ): Promise<void> {
    if (!this.roomId) return;
    const onlineUserIds = this.getOnlineUserIds();
    const result = await leaveRoomParticipant(
      this.env.ROOM_DB,
      this.roomId,
      userId,
      leftAt,
      onlineUserIds,
    );
    if (!result) return;

    this.room = result.room;
    this.participants = result.participants;

    if (result.roomClosed) {
      this.broadcast({
        type: "room-closed",
        reason: "empty",
        closedBy: null,
        closedAt: result.room.closedAt ?? leftAt,
      });
      for (const socket of this.ctx.getWebSockets()) {
        const socketMeta = readAttachment(socket);
        if (socketMeta) {
          socket.serializeAttachment({
            ...socketMeta,
            intentional: true,
          } satisfies ConnectionAttachment);
        }
        try {
          socket.close(CLOSE_CODE_EMPTY, "Room closed");
        } catch {
          // Ignore already-closed sockets.
        }
      }
      await this.clearStoredState();
      return;
    }

    this.broadcast({
      type: "participant-left",
      userId,
      reason,
      ...(result.newAdminUserId
        ? { newAdminUserId: result.newAdminUserId }
        : {}),
    });
    if (result.newAdminUserId) {
      this.broadcast({
        type: "admin-changed",
        adminUserId: result.newAdminUserId,
        participants: this.participantsWithPresence(),
      });
    }
    this.broadcastQualityPolicy();
  }

  private async closeRoomInternal(
    reason: "admin-closed" | "empty" | "expired",
    closedBy: string | null,
  ): Promise<void> {
    if (!this.roomId) return;
    const closedAt = new Date().toISOString();
    await closeRoomInDb(this.env.ROOM_DB, this.roomId, closedAt);
    const closedRoom = await getRoomRecord(this.env.ROOM_DB, this.roomId);
    if (closedRoom) this.room = closedRoom;

    for (const socket of this.ctx.getWebSockets()) {
      const socketMeta = readAttachment(socket);
      this.sendJson(socket, {
        type: "room-closed",
        reason,
        closedBy,
        closedAt,
      });
      if (socketMeta) {
        socket.serializeAttachment({
          ...socketMeta,
          intentional: true,
        } satisfies ConnectionAttachment);
      }
      try {
        socket.close(
          reason === "empty" ? CLOSE_CODE_EMPTY : CLOSE_CODE_ADMIN_CLOSED,
          reason,
        );
      } catch {
        // Ignore already-closed sockets.
      }
    }

    this.recentMessages = [];
    this.chatTimes.clear();
    this.participants = [];
    this.loaded = false;
    await this.clearStoredState();
  }

  private async clearStoredState(): Promise<void> {
    try {
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
    } catch (error) {
      console.error("Failed to clear CallRoom storage", error);
    }
  }

  private async initializeIdleDeadline(): Promise<void> {
    if (!this.room || this.room.status !== "active") return;
    const existing = await this.ctx.storage.get<number>(IDLE_CLOSE_AT_KEY);
    if (existing != null) return;
    const createdAt = Date.parse(this.room.createdAt);
    const base = Number.isNaN(createdAt) ? Date.now() : createdAt;
    await this.ctx.storage.put(IDLE_CLOSE_AT_KEY, base + PENDING_ROOM_TTL_MS);
    await this.scheduleNextAlarm();
  }

  private isIdleExpired(now: number): boolean {
    if (!this.room) return false;
    const createdAt = Date.parse(this.room.createdAt);
    if (Number.isNaN(createdAt)) return false;
    return now >= createdAt + PENDING_ROOM_TTL_MS;
  }

  private async ensureRoom(roomId: string): Promise<void> {
    if (!roomId) return;
    if (!this.roomId) {
      const stored = await this.ctx.storage.get<string>(ROOM_ID_KEY);
      if (stored && stored !== roomId) {
        throw new Error("Room id mismatch for CallRoom instance");
      }
      this.roomId = roomId;
      if (!stored) {
        await this.ctx.storage.put(ROOM_ID_KEY, roomId);
      }
    } else if (this.roomId !== roomId) {
      throw new Error("Room id mismatch for CallRoom instance");
    }
    await this.ensureLoaded();
  }

  private async ensureLoaded(force = false): Promise<boolean> {
    if (!this.roomId) {
      const stored = await this.ctx.storage.get<string>(ROOM_ID_KEY);
      if (!stored) return false;
      this.roomId = stored;
    }
    if (!this.loaded || force) {
      const [room, participants] = await Promise.all([
        getRoomRecord(this.env.ROOM_DB, this.roomId),
        getRoomParticipants(this.env.ROOM_DB, this.roomId),
      ]);
      this.room = room;
      this.participants = participants;
      this.loaded = true;
    }
    return true;
  }

  private async parseJsonBody(
    request: Request,
  ): Promise<Record<string, unknown> | null> {
    try {
      const body: unknown = await request.json();
      return isRecord(body) ? body : null;
    } catch {
      return null;
    }
  }

  private getOnlineUserIds(exclude?: WebSocket): Set<string> {
    const online = new Set<string>();
    for (const socket of this.ctx.getWebSockets()) {
      if (socket === exclude || socket.readyState === 3) continue;
      const meta = readAttachment(socket);
      if (meta) online.add(meta.userId);
    }
    return online;
  }

  private withPresence(
    participant: RoomParticipant,
    onlineUserIds = this.getOnlineUserIds(),
  ): RoomParticipantPresence {
    return {
      ...participant,
      online: onlineUserIds.has(participant.userId),
    };
  }

  private participantsWithPresence(): RoomParticipantPresence[] {
    const online = this.getOnlineUserIds();
    return this.participants.map((participant) =>
      this.withPresence(participant, online),
    );
  }

  private hasOpenSocketFor(userId: string, exclude?: WebSocket): boolean {
    for (const socket of this.ctx.getWebSockets()) {
      if (socket === exclude) continue;
      const meta = readAttachment(socket);
      if (meta?.userId === userId && socket.readyState !== 3) return true;
    }
    return false;
  }

  private buildQualityPolicy(exclude?: WebSocket): QualityPolicy | null {
    if (!this.room) return null;
    const relayUsers = new Set<string>();
    for (const socket of this.ctx.getWebSockets()) {
      if (socket === exclude || socket.readyState === 3) continue;
      const meta = readAttachment(socket);
      if (meta?.relay) relayUsers.add(meta.userId);
    }
    const relayCount = relayUsers.size;
    const forced = relayCount > this.room.maxParticipants / 2;
    return {
      mode: forced ? "forced" : "adaptive",
      maxResolution: forced ? "480p" : "720p",
      reason: forced ? "turn-threshold" : "default",
      relayCount,
      maxParticipants: this.room.maxParticipants,
    };
  }

  private broadcastQualityPolicy(exclude?: WebSocket): void {
    const policy = this.buildQualityPolicy(exclude);
    if (!policy) return;
    this.broadcast({ type: "quality-policy", ...policy }, exclude);
  }

  private async getPendingLeaves(): Promise<PendingLeaves> {
    const stored = await this.ctx.storage.get<unknown>(PENDING_LEAVES_KEY);
    if (!isRecord(stored)) return {};
    const result: PendingLeaves = {};
    for (const [userId, deadline] of Object.entries(stored)) {
      if (typeof deadline === "number" && Number.isFinite(deadline)) {
        result[userId] = deadline;
      }
    }
    return result;
  }

  private async clearPendingLeave(userId: string): Promise<void> {
    const pending = await this.getPendingLeaves();
    if (!(userId in pending)) {
      await this.scheduleNextAlarm();
      return;
    }
    delete pending[userId];
    if (Object.keys(pending).length === 0) {
      await this.ctx.storage.delete(PENDING_LEAVES_KEY);
    } else {
      await this.ctx.storage.put(PENDING_LEAVES_KEY, pending);
    }
    await this.scheduleNextAlarm();
  }

  private async removePendingLeaveForUser(userId: string): Promise<void> {
    const pending = await this.getPendingLeaves();
    if (!(userId in pending)) return;
    delete pending[userId];
    if (Object.keys(pending).length === 0) {
      await this.ctx.storage.delete(PENDING_LEAVES_KEY);
    } else {
      await this.ctx.storage.put(PENDING_LEAVES_KEY, pending);
    }
    await this.scheduleNextAlarm();
  }

  private async scheduleNextAlarm(): Promise<void> {
    const pending = await this.getPendingLeaves();
    const deadlines = Object.values(pending);
    const idleAt = await this.ctx.storage.get<number>(IDLE_CLOSE_AT_KEY);
    if (typeof idleAt === "number") deadlines.push(idleAt);
    if (deadlines.length === 0) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    await this.ctx.storage.setAlarm(Math.min(...deadlines));
  }

  private sendJson(ws: WebSocket, payload: unknown): void {
    try {
      ws.send(JSON.stringify(payload));
    } catch (error) {
      console.error("Failed to send WebSocket message", error);
    }
  }

  private sendError(ws: WebSocket, code: string, message: string): void {
    this.sendJson(ws, { type: "error", code, message });
  }

  private broadcast(payload: unknown, exclude?: WebSocket): void {
    const serialized = JSON.stringify(payload);
    for (const socket of this.ctx.getWebSockets()) {
      if (socket === exclude) continue;
      try {
        socket.send(serialized);
      } catch (error) {
        console.error("Failed to broadcast WebSocket message", error);
      }
    }
  }

  private closeSocket(
    ws: WebSocket,
    code: number,
    reason: string,
    meta: ConnectionAttachment | null,
  ): void {
    try {
      if (meta) {
        ws.serializeAttachment({
          ...meta,
          intentional: true,
        } satisfies ConnectionAttachment);
      }
      ws.close(code, reason);
    } catch {
      // Ignore already-closed sockets.
    }
  }
}
