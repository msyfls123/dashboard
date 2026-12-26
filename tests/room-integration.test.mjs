import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import WebSocket from "ws";

import { assertValidSchema, ROOT } from "./room-schema.mjs";

const DIST_ENTRY = path.join(ROOT, "dist/server/entry.mjs");
const DIST_CONFIG = path.join(ROOT, "dist/server/wrangler.json");
const WRANGLER_BIN = path.join(
  ROOT,
  "node_modules/.bin",
  process.platform === "win32" ? "wrangler.cmd" : "wrangler",
);
const AUTH_MIGRATION = path.join(
  ROOT,
  "node_modules/@ebichu-cc/auth/migrations/0001_init.sql",
);
const ROOM_MIGRATION = path.join(ROOT, "migrations/room/0001_init.sql");

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

const users = {
  creator: { id: "contract_creator", email: "creator@contract.test" },
  member: { id: "contract_member", email: "member@contract.test" },
  third: { id: "contract_third", email: "third@contract.test" },
};
const tokens = {};
const openClients = [];

let persistDir;
let devProcess;
let devLogs = "";
let devExited = false;
let baseUrl;
let wsBaseUrl;

function wrangler(args) {
  return execFileSync(WRANGLER_BIN, [...args, "--persist-to", persistDir], {
    cwd: ROOT,
    env: {
      ...process.env,
      CI: "true",
      WRANGLER_SEND_METRICS: "false",
    },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function seedDatabase() {
  wrangler([
    "d1",
    "execute",
    "AUTH_DB",
    "--local",
    "--file",
    AUTH_MIGRATION,
  ]);
  wrangler(["d1", "execute", "ROOM_DB", "--local", "--file", ROOM_MIGRATION]);

  const now = Math.floor(Date.now() / 1000);
  const statements = [];
  for (const [key, user] of Object.entries(users)) {
    tokens[key] = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(tokens[key]).digest("hex");
    statements.push(
      `INSERT INTO users (id, email, password_hash, password_salt, created_at, updated_at) VALUES ('${user.id}', '${user.email}', 'x', 'y', ${now}, ${now});`,
    );
    statements.push(
      `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at, last_used_at) VALUES ('${randomUUID()}', '${user.id}', '${tokenHash}', ${now + 3600}, ${now}, ${now});`,
    );
  }
  wrangler([
    "d1",
    "execute",
    "AUTH_DB",
    "--local",
    "--command",
    statements.join(" "),
  ]);
}

async function waitForServer() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (devExited) break;
    try {
      const response = await fetch(`${baseUrl}/api/rooms`, {
        headers: { Authorization: `Bearer ${tokens.creator}` },
      });
      if (response.status === 200) return;
    } catch {
      // Server is still starting.
    }
    await delay(250);
  }
  throw new Error(`wrangler dev did not become ready:\n${devLogs}`);
}

async function api(pathname, { method = "GET", token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: response.status, body: parsed };
}

class WsClient {
  constructor(token, roomId) {
    this.messages = [];
    this.waiters = [];
    this.protocolErrors = [];
    this.closeInfo = null;
    this.closeWaiters = [];
    this.socket = new WebSocket(
      `${wsBaseUrl}/api/rooms/${encodeURIComponent(roomId)}/ws`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    openClients.push(this);
    this.opened = new Promise((resolve, reject) => {
      this.socket.once("open", resolve);
      this.socket.once("error", reject);
    });
    this.socket.on("message", (raw) => {
      const text = raw.toString();
      let message;
      try {
        message = JSON.parse(text);
      } catch {
        this.protocolErrors.push(`invalid JSON: ${text}`);
        return;
      }
      try {
        assertValidSchema("ServerMessage", message, "server ws message");
      } catch (error) {
        this.protocolErrors.push(error.message);
      }
      this.handleMessage(message);
    });
    this.socket.on("close", (code, reason) => {
      this.closeInfo = { code, reason: reason.toString() };
      for (const resolve of this.closeWaiters.splice(0)) resolve(this.closeInfo);
    });
  }

  handleMessage(message) {
    const index = this.waiters.findIndex((waiter) => waiter.match(message));
    if (index >= 0) {
      const [waiter] = this.waiters.splice(index, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(message);
    } else {
      this.messages.push(message);
    }
  }

  async open() {
    await this.opened;
    return this;
  }

  next(match, timeoutMs = 5000) {
    const predicate =
      typeof match === "string" ? (message) => message.type === match : match;
    const index = this.messages.findIndex(predicate);
    if (index >= 0) {
      return Promise.resolve(this.messages.splice(index, 1)[0]);
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        match: predicate,
        resolve,
        reject,
        timer: null,
      };
      waiter.timer = setTimeout(() => {
        const waiterIndex = this.waiters.indexOf(waiter);
        if (waiterIndex >= 0) this.waiters.splice(waiterIndex, 1);
        reject(
          new Error(
            `timed out waiting for WS message; queued: ${this.messages
              .map((message) => message.type)
              .join(", ")}`,
          ),
        );
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  waitClose(timeoutMs = 5000) {
    if (this.closeInfo) return Promise.resolve(this.closeInfo);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("timed out waiting for WS close")),
        timeoutMs,
      );
      this.closeWaiters.push((info) => {
        clearTimeout(timer);
        resolve(info);
      });
    });
  }

  send(payload) {
    this.socket.send(JSON.stringify(payload));
  }

  close() {
    try {
      this.socket.close();
    } catch {
      // Ignore already-closed sockets.
    }
  }
}

let roomId;

before(async () => {
  assert.ok(
    existsSync(DIST_ENTRY) && existsSync(DIST_CONFIG),
    "Run `npm run build` before `npm run test:integration`",
  );
  persistDir = mkdtempSync(path.join(os.tmpdir(), "dashboard-contract-"));
  seedDatabase();

  const port = await getFreePort();
  baseUrl = `http://127.0.0.1:${port}`;
  wsBaseUrl = `ws://127.0.0.1:${port}`;

  devProcess = spawn(
    WRANGLER_BIN,
    [
      "dev",
      "-c",
      DIST_CONFIG,
      "--port",
      String(port),
      "--ip",
      "127.0.0.1",
      "--local",
      "--persist-to",
      persistDir,
      "--log-level",
      "error",
      "--show-interactive-dev-session",
      "false",
    ],
    {
      cwd: ROOT,
      detached: process.platform !== "win32",
      env: {
        ...process.env,
        CI: "true",
        WRANGLER_SEND_METRICS: "false",
        ACCESS_KEY_ID: "test",
        SECRET_ACCESS_KEY: "test",
        HUAWEI_CLIENT_ID: "test",
        HUAWEI_CLIENT_SECRET: "test",
        TURN_SHARED_SECRET: "test",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const collectLogs = (chunk) => {
    devLogs = `${devLogs}${chunk.toString()}`.slice(-12000);
  };
  devProcess.stdout.on("data", collectLogs);
  devProcess.stderr.on("data", collectLogs);
  devProcess.once("exit", () => {
    devExited = true;
  });

  await waitForServer();
});

after(async () => {
  for (const client of openClients) client.close();
  if (devProcess && !devExited) {
    const exited = new Promise((resolve) =>
      devProcess.once("exit", () => resolve()),
    );
    try {
      if (process.platform === "win32") devProcess.kill("SIGTERM");
      else process.kill(-devProcess.pid, "SIGTERM");
    } catch {
      try {
        devProcess.kill("SIGTERM");
      } catch {
        // Ignore already-exited processes.
      }
    }
    await Promise.race([exited, delay(3000)]);
    if (!devExited) {
      try {
        if (process.platform === "win32") devProcess.kill("SIGKILL");
        else process.kill(-devProcess.pid, "SIGKILL");
      } catch {
        // Ignore already-exited processes.
      }
    }
  }
  if (persistDir) rmSync(persistDir, { recursive: true, force: true });
});

test("HTTP room API conforms to shared schema", async () => {
  const unauthorized = await api("/api/rooms");
  assert.equal(unauthorized.status, 401);
  assertValidSchema("JoinError", unauthorized.body, "unauthorized GET /api/rooms");

  const invalidCreate = await api("/api/rooms", {
    method: "POST",
    token: tokens.creator,
    body: { name: "", maxParticipants: 5, password: "x" },
  });
  assert.equal(invalidCreate.status, 400);
  assertValidSchema("JoinError", invalidCreate.body, "invalid create error");

  const created = await api("/api/rooms", {
    method: "POST",
    token: tokens.creator,
    body: {
      name: "Contract room",
      maxParticipants: 2,
      password: "contract-password",
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assertValidSchema("CreateRoomResponse", created.body, "create room response");
  const room = created.body.room;
  roomId = room.id;
  assert.equal(room.adminUserId, users.creator.id);
  assert.equal(room.participantCount, 1);
  assert.equal(room.hasPassword, true);

  const list = await api("/api/rooms", { token: tokens.creator });
  assert.equal(list.status, 200);
  assertValidSchema("RoomListResponse", list.body, "room list response");
  assert.ok(list.body.rooms.some((entry) => entry.id === roomId));

  const passwordRequired = await api(`/api/rooms/${roomId}/join`, {
    method: "POST",
    token: tokens.member,
    body: {},
  });
  assert.equal(passwordRequired.status, 403);
  assert.equal(passwordRequired.body.code, "PASSWORD_REQUIRED");
  assertValidSchema("JoinError", passwordRequired.body, "password required error");

  const wrongPassword = await api(`/api/rooms/${roomId}/join`, {
    method: "POST",
    token: tokens.member,
    body: { password: "wrong-password" },
  });
  assert.equal(wrongPassword.status, 403);
  assert.equal(wrongPassword.body.code, "INVALID_PASSWORD");
  assertValidSchema("JoinError", wrongPassword.body, "invalid password error");

  const joined = await api(`/api/rooms/${roomId}/join`, {
    method: "POST",
    token: tokens.member,
    body: { password: "contract-password" },
  });
  assert.equal(joined.status, 200, JSON.stringify(joined.body));
  assertValidSchema("JoinResponse", joined.body, "join response");
  assert.equal(joined.body.participant.userId, users.member.id);
  assert.equal(joined.body.participants.length, 2);

  const creatorRejoin = await api(`/api/rooms/${roomId}/join`, {
    method: "POST",
    token: tokens.creator,
    body: {},
  });
  assert.equal(creatorRejoin.status, 200);
  assertValidSchema("JoinResponse", creatorRejoin.body, "creator rejoin response");

  const roomFull = await api(`/api/rooms/${roomId}/join`, {
    method: "POST",
    token: tokens.third,
    body: { password: "contract-password" },
  });
  assert.equal(roomFull.status, 409);
  assert.equal(roomFull.body.code, "ROOM_FULL");
  assertValidSchema("JoinError", roomFull.body, "room full error");

  const turn = await api("/api/turn-credentials", { token: tokens.creator });
  assert.equal(turn.status, 200);
  assertValidSchema("TurnCredentials", turn.body, "turn credentials response");
  assert.ok(turn.body.iceServers.length >= 1);
});

test("WebSocket room signaling conforms to shared schema", async () => {
  assert.ok(roomId, "roomId must be created by the HTTP test");

  const creator = new WsClient(tokens.creator, roomId);
  await creator.open();
  const creatorState = await creator.next("room-state");
  assertValidSchema("RoomStateMessage", creatorState, "creator room-state");
  assert.equal(creatorState.self.userId, users.creator.id);
  assert.equal(creatorState.self.online, true);
  assert.equal(
    creatorState.participants.find((item) => item.userId === users.member.id)
      ?.online,
    false,
  );
  const initialPolicy = await creator.next("quality-policy");
  assert.equal(initialPolicy.mode, "adaptive");
  assert.equal(initialPolicy.maxResolution, "720p");

  const member = new WsClient(tokens.member, roomId);
  await member.open();
  const memberState = await member.next("room-state");
  assertValidSchema("RoomStateMessage", memberState, "member room-state");
  assert.equal(memberState.self.userId, users.member.id);
  assert.ok(memberState.participants.every((item) => item.online === true));

  const joinedNotice = await creator.next("participant-joined");
  assert.equal(joinedNotice.participant.userId, users.member.id);
  await Promise.all([
    creator.next("quality-policy"),
    member.next("quality-policy"),
  ]);

  creator.send({ type: "ping", ts: 123456 });
  const pong = await creator.next("pong");
  assert.equal(pong.ts, 123456);

  creator.send({ type: "chat", text: "hello contract" });
  const [creatorChat, memberChat] = await Promise.all([
    creator.next("chat"),
    member.next("chat"),
  ]);
  assert.equal(creatorChat.message.text, "hello contract");
  assert.equal(creatorChat.message.fromUserId, users.creator.id);
  assert.equal(creatorChat.message.id, memberChat.message.id);

  member.send({ type: "media-state", camera: false, microphone: true });
  const mediaState = await creator.next("media-state");
  assert.equal(mediaState.from, users.member.id);
  assert.equal(mediaState.camera, false);
  assert.equal(mediaState.microphone, true);

  creator.send({
    type: "signal",
    to: users.member.id,
    data: { kind: "offer", sdp: "v=0\r\n" },
  });
  const offer = await member.next("signal");
  assert.equal(offer.from, users.creator.id);
  assert.equal(offer.data.kind, "offer");

  member.send({
    type: "signal",
    to: users.creator.id,
    data: {
      kind: "ice-candidate",
      candidate: {
        candidate: "candidate:1 1 udp 1 127.0.0.1 12345 typ host",
        sdpMid: "0",
        sdpMLineIndex: 0,
      },
    },
  });
  const candidate = await creator.next("signal");
  assert.equal(candidate.data.kind, "ice-candidate");

  creator.send({ type: "signal", to: "missing_user", data: { kind: "offer", sdp: "" } });
  const missingTarget = await creator.next("error");
  assert.equal(missingTarget.code, "TARGET_NOT_FOUND");

  creator.send({ type: "unknown-type" });
  const invalidMessage = await creator.next("error");
  assert.equal(invalidMessage.code, "INVALID_MESSAGE");

  creator.send({ type: "relay-state", relay: true });
  const [creatorPolicy1, memberPolicy1] = await Promise.all([
    creator.next("quality-policy"),
    member.next("quality-policy"),
  ]);
  assert.equal(creatorPolicy1.relayCount, 1);
  assert.equal(creatorPolicy1.mode, "adaptive");
  assert.equal(memberPolicy1.mode, "adaptive");

  member.send({ type: "relay-state", relay: true });
  const [creatorPolicy2, memberPolicy2] = await Promise.all([
    creator.next("quality-policy"),
    member.next("quality-policy"),
  ]);
  assert.equal(creatorPolicy2.relayCount, 2);
  assert.equal(creatorPolicy2.mode, "forced");
  assert.equal(creatorPolicy2.maxResolution, "480p");
  assert.equal(memberPolicy2.mode, "forced");

  creator.send({ type: "leave" });
  const left = await member.next("participant-left");
  assert.equal(left.userId, users.creator.id);
  assert.equal(left.reason, "left");
  assert.equal(left.newAdminUserId, users.member.id);
  const adminChanged = await member.next("admin-changed");
  assert.equal(adminChanged.adminUserId, users.member.id);
  const policyAfterLeave = await member.next("quality-policy");
  assert.equal(policyAfterLeave.relayCount, 1);
  assert.equal(policyAfterLeave.mode, "adaptive");
  assert.equal(policyAfterLeave.maxResolution, "720p");
  const creatorClose = await creator.waitClose();
  assert.equal(creatorClose.code, 4003);

  member.send({ type: "close-room" });
  const roomClosed = await member.next("room-closed");
  assert.equal(roomClosed.reason, "admin-closed");
  assert.equal(roomClosed.closedBy, users.member.id);
  const memberClose = await member.waitClose();
  assert.equal(memberClose.code, 4001);

  assert.deepEqual(creator.protocolErrors, []);
  assert.deepEqual(member.protocolErrors, []);

  const listAfterClose = await api("/api/rooms", { token: tokens.creator });
  assert.equal(listAfterClose.status, 200);
  assertValidSchema("RoomListResponse", listAfterClose.body, "room list after close");
  assert.ok(!listAfterClose.body.rooms.some((entry) => entry.id === roomId));

  const joinClosed = await api(`/api/rooms/${roomId}/join`, {
    method: "POST",
    token: tokens.creator,
    body: {},
  });
  assert.equal(joinClosed.status, 409);
  assert.equal(joinClosed.body.code, "ROOM_CLOSED");
  assertValidSchema("JoinError", joinClosed.body, "join closed room error");
});
