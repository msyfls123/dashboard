import { actions } from "astro:actions";
import {
  ArrowLeft,
  Copy,
  Crown,
  Loader2,
  Lock,
  LogOut,
  MessageSquare,
  Mic,
  MicOff,
  Power,
  RefreshCw,
  Send,
  Users,
  Video,
  VideoOff,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";

import type { NavLinkGroup } from "@/components/AppSidebar";
import { DashboardShell } from "@/components/DashboardShell";
import { GridBackground } from "@/components/bucket/GridBackground";
import { RoomAvatar } from "@/components/room/RoomAvatar";
import { RoomDebugPanel } from "@/components/room/RoomDebugPanel";
import { MobileRoomOverlay } from "@/components/room/MobileRoomOverlay";
import { VideoGrid, type VideoTileData } from "@/components/room/VideoGrid";
import { useRoomMedia } from "@/components/room/useRoomMedia";
import { useVideoLayout } from "@/components/room/useVideoLayout";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { videoAspectRatioCss } from "@/lib/room/media";
import {
  ROOM_LIMITS,
  type ChatMessage,
  type QualityPolicy,
  type RoomJoinError,
  type RoomJoinResponse,
  type RoomParticipant,
  type RoomSummary,
} from "@/lib/room/types";

interface RoomPageProps {
  links: NavLinkGroup[];
  user: { email: string };
  returnTo: string;
  versionId?: string;
  room: RoomSummary | null;
  participants: RoomParticipant[];
  membership: RoomParticipant | null;
  requiresPassword: boolean;
  initialPassword: string | null;
  passwordError: string | null;
}

type ParticipantView = RoomParticipant & { online?: boolean };

type SocketStatus =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "closed";

type BottomTab = "manage" | "members" | "debug";

function formatGmt8(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function formatTimeGmt8(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function closedReasonLabel(reason: string | null): string {
  switch (reason) {
    case "admin-closed":
      return "管理员关闭了房间";
    case "empty":
      return "所有成员已退出，房间自动关闭";
    case "expired":
      return "房间长时间无人进入，已自动关闭";
    default:
      return "该房间已关闭";
  }
}

function socketStatusLabel(status: SocketStatus): string {
  switch (status) {
    case "connected":
      return "已连接";
    case "connecting":
      return "连接中...";
    case "reconnecting":
      return "重连中...";
    case "closed":
      return "已断开";
    default:
      return "未连接";
  }
}

function BackToList() {
  return (
    <a
      href="/room"
      className={buttonVariants({ variant: "outline", size: "sm" })}
    >
      <ArrowLeft />
      返回房间列表
    </a>
  );
}

export function RoomPage({
  links,
  user,
  returnTo,
  versionId,
  room: initialRoom,
  participants: initialParticipants,
  membership: initialMembership,
  requiresPassword,
  initialPassword,
  passwordError: initialPasswordError,
}: RoomPageProps) {
  const [room, setRoom] = useState<RoomSummary | null>(initialRoom);
  const [participants, setParticipants] = useState<ParticipantView[]>(
    initialParticipants,
  );
  const [membership, setMembership] = useState<RoomParticipant | null>(
    initialMembership,
  );
  const [password, setPassword] = useState(initialPassword ?? "");
  const [newPassword, setNewPassword] = useState("");
  const [needsPassword, setNeedsPassword] = useState(
    Boolean(initialRoom) &&
      initialRoom?.status === "active" &&
      requiresPassword &&
      !initialPassword,
  );
  const [passwordError, setPasswordError] = useState<string | null>(
    initialPasswordError,
  );
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [resettingPassword, setResettingPassword] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatText, setChatText] = useState("");
  const [socketStatus, setSocketStatus] = useState<SocketStatus>("idle");
  const [qualityPolicy, setQualityPolicy] = useState<QualityPolicy | null>(
    null,
  );
  const [closedReason, setClosedReason] = useState<string | null>(null);
  const [bottomTab, setBottomTab] = useState<BottomTab>("manage");
  const [spotlightUserId, setSpotlightUserId] = useState<string | null>(null);
  const [mutedPeers, setMutedPeers] = useState<Set<string>>(() => new Set());
  const [hiddenPeers, setHiddenPeers] = useState<Set<string>>(() => new Set());
  const { aspectRatio, isMobile } = useVideoLayout();

  const autoJoinStarted = useRef(false);
  const socketRef = useRef<WebSocket | null>(null);
  const leavingRef = useRef(false);
  const messageEndRef = useRef<HTMLDivElement | null>(null);

  const roomId = room?.id ?? null;
  const roomStatus = room?.status ?? null;
  const membershipUserId = membership?.userId ?? null;

  const sendPacket = useCallback(
    (payload: Record<string, unknown>, silent = false) => {
      const socket = socketRef.current;
      if (!socket || socket.readyState !== WebSocket.OPEN) {
        if (!silent) setError("连接已断开，请稍后重试");
        return false;
      }
      try {
        socket.send(JSON.stringify(payload));
        return true;
      } catch {
        if (!silent) setError("发送失败，请重试");
        return false;
      }
    },
    [],
  );

  const media = useRoomMedia({
    selfUserId: membershipUserId,
    active: Boolean(membership && roomStatus === "active"),
    qualityPolicy,
    sendPacket,
  });
  const mediaRef = useRef(media);
  mediaRef.current = media;

  useEffect(() => {
    messageEndRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);

  useEffect(() => {
    if (!spotlightUserId) return;
    const stillVisible = participants.some(
      (item) =>
        item.userId === spotlightUserId &&
        (item.online === true || item.userId === membershipUserId),
    );
    if (!stillVisible) setSpotlightUserId(null);
  }, [membershipUserId, participants, spotlightUserId]);

  const performJoin = useCallback(
    async (passwordValue?: string) => {
      if (!roomId) return;
      setJoining(true);
      setError(null);
      try {
        const response = await fetch(
          `/api/rooms/${encodeURIComponent(roomId)}/join`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(passwordValue ? { password: passwordValue } : {}),
          },
        );
        const payload = (await response.json().catch(() => null)) as
          | (RoomJoinResponse & Partial<RoomJoinError>)
          | null;

        if (!response.ok || !payload || !("room" in payload)) {
          const code = payload?.code;
          const message = payload?.error ?? "加入房间失败";
          if (code === "PASSWORD_REQUIRED" || code === "INVALID_PASSWORD") {
            setNeedsPassword(true);
            setPasswordError(
              code === "INVALID_PASSWORD" ? "密码不正确，请重试" : "请输入房间密码",
            );
          }
          setError(message);
          return;
        }

        setRoom(payload.room);
        setParticipants(payload.participants);
        setMembership(payload.participant);
        setNeedsPassword(false);
        setPasswordError(null);
        if (passwordValue) {
          setPassword(passwordValue);
        }
      } catch (joinError) {
        setError(
          joinError instanceof Error ? joinError.message : "加入房间失败，请重试",
        );
      } finally {
        setJoining(false);
      }
    },
    [roomId],
  );

  useEffect(() => {
    if (!room || room.status !== "active" || membership) return;
    if (needsPassword || joining) return;
    if (autoJoinStarted.current) return;
    autoJoinStarted.current = true;
    void performJoin(initialPassword ?? undefined);
  }, [initialPassword, membership, needsPassword, joining, performJoin, room]);

  useEffect(() => {
    if (!roomId || !membershipUserId || roomStatus !== "active") return;

    let disposed = false;
    let socket: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let attempts = 0;

    const connect = () => {
      if (disposed) return;
      setSocketStatus(attempts === 0 ? "connecting" : "reconnecting");
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const nextSocket = new WebSocket(
        `${protocol}//${window.location.host}/api/rooms/${encodeURIComponent(roomId)}/ws`,
      );
      socket = nextSocket;
      socketRef.current = nextSocket;

      nextSocket.onopen = () => {
        if (disposed) return;
        attempts = 0;
        setSocketStatus("connected");
        setError(null);
      };

      nextSocket.onmessage = (event) => {
        if (disposed || typeof event.data !== "string") return;
        let payload: unknown;
        try {
          payload = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!payload || typeof payload !== "object") return;
        const data = payload as Record<string, unknown>;

        switch (data.type) {
          case "room-state": {
            if (data.room && typeof data.room === "object") {
              setRoom(data.room as RoomSummary);
            }
            if (Array.isArray(data.participants)) {
              const list = data.participants as ParticipantView[];
              setParticipants(list);
              mediaRef.current.handleRoomState(
                list
                  .filter((item) => item.online === true)
                  .map((item) => item.userId),
              );
            }
            if (Array.isArray(data.recentMessages)) {
              setMessages(data.recentMessages as ChatMessage[]);
            }
            if (data.self && typeof data.self === "object") {
              const self = data.self as RoomParticipant;
              setMembership((previous) =>
                previous
                  ? {
                      ...previous,
                      role: self.role,
                      joinOrder: self.joinOrder,
                      email: self.email,
                    }
                  : previous,
              );
            }
            break;
          }
          case "participant-joined": {
            const participant = data.participant as
              | ParticipantView
              | undefined;
            if (!participant) break;
            setParticipants((previous) => {
              const updated = previous.some(
                (item) => item.userId === participant.userId,
              )
                ? previous.map((item) =>
                    item.userId === participant.userId
                      ? { ...item, ...participant, online: true }
                      : item,
                  )
                : [...previous, { ...participant, online: true }];
              return [...updated].sort(
                (left, right) => left.joinOrder - right.joinOrder,
              );
            });
            mediaRef.current.handleParticipantJoined(participant.userId);
            break;
          }
          case "participant-left": {
            const leftUserId =
              typeof data.userId === "string" ? data.userId : null;
            if (!leftUserId) break;
            if (
              typeof data.newAdminUserId === "string" &&
              data.newAdminUserId
            ) {
              setRoom((previous) =>
                previous
                  ? { ...previous, adminUserId: data.newAdminUserId as string }
                  : previous,
              );
            }
            if (leftUserId === membershipUserId) {
              setMembership(null);
              setError("你已离开房间");
              break;
            }
            setParticipants((previous) =>
              previous.filter((item) => item.userId !== leftUserId),
            );
            mediaRef.current.handleParticipantLeft(leftUserId);
            break;
          }
          case "admin-changed": {
            const adminUserId =
              typeof data.adminUserId === "string" ? data.adminUserId : null;
            if (adminUserId) {
              setRoom((previous) =>
                previous ? { ...previous, adminUserId } : previous,
              );
            }
            if (Array.isArray(data.participants)) {
              const updated = data.participants as ParticipantView[];
              setParticipants(updated);
              const self = updated.find(
                (item) => item.userId === membershipUserId,
              );
              if (self) {
                setMembership((previous) =>
                  previous
                    ? {
                        ...previous,
                        role: self.role,
                        joinOrder: self.joinOrder,
                        email: self.email,
                      }
                    : previous,
                );
              }
            }
            break;
          }
          case "signal": {
            const from = typeof data.from === "string" ? data.from : null;
            if (from) {
              mediaRef.current.handleSignal(from, data.data);
            }
            break;
          }
          case "media-state": {
            const from = typeof data.from === "string" ? data.from : null;
            if (from) {
              mediaRef.current.handleMediaState(
                from,
                data.camera === true,
                data.microphone === true,
              );
            }
            break;
          }
          case "chat": {
            const message = data.message as ChatMessage | undefined;
            if (!message || typeof message.id !== "string") break;
            setMessages((previous) => {
              if (previous.some((item) => item.id === message.id)) {
                return previous;
              }
              const next = [...previous, message];
              return next.length > 200 ? next.slice(next.length - 200) : next;
            });
            break;
          }
          case "quality-policy": {
            const maxResolution =
              data.maxResolution === "480p" ? "480p" : "720p";
            const mode = data.mode === "forced" ? "forced" : "adaptive";
            const reason =
              data.reason === "turn-threshold" ? "turn-threshold" : "default";
            if (typeof data.maxParticipants === "number") {
              setQualityPolicy({
                mode,
                maxResolution,
                reason,
                relayCount:
                  typeof data.relayCount === "number" ? data.relayCount : 0,
                maxParticipants: data.maxParticipants,
              });
            }
            break;
          }
          case "room-closed": {
            const closedAt =
              typeof data.closedAt === "string"
                ? data.closedAt
                : new Date().toISOString();
            setClosedReason(
              typeof data.reason === "string" ? data.reason : null,
            );
            setRoom((previous) =>
              previous
                ? { ...previous, status: "closed", closedAt }
                : previous,
            );
            setSocketStatus("closed");
            break;
          }
          case "error": {
            setError(
              typeof data.message === "string" ? data.message : "发生错误",
            );
            break;
          }
          default:
            break;
        }
      };

      nextSocket.onclose = (event) => {
        if (socketRef.current === nextSocket) {
          socketRef.current = null;
        }
        if (disposed) return;

        if (leavingRef.current) {
          setSocketStatus("closed");
          window.location.assign("/room");
          return;
        }
        if (event.code === 4001 || event.code === 4002) {
          setSocketStatus("closed");
          return;
        }
        if (event.code === 4003) {
          setSocketStatus("closed");
          setMembership(null);
          setError("你已离开房间");
          return;
        }
        if (event.code === 4004) {
          setSocketStatus("closed");
          setError("身份验证失效，请重新登录");
          return;
        }
        if (event.code === 4005) {
          setSocketStatus("closed");
          return;
        }

        attempts += 1;
        setSocketStatus("reconnecting");
        const delay = Math.min(
          1000 * 2 ** Math.min(attempts - 1, 4),
          10_000,
        );
        reconnectTimer = window.setTimeout(connect, delay);
      };

      nextSocket.onerror = () => {
        // onclose handles reconnect behavior.
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer != null) window.clearTimeout(reconnectTimer);
      if (socket) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onclose = null;
        socket.onerror = null;
        try {
          socket.close();
        } catch {
          // Ignore sockets that are already closed.
        }
      }
      if (socketRef.current === socket) {
        socketRef.current = null;
      }
    };
  }, [membershipUserId, roomId, roomStatus]);

  const handlePasswordSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (password === "") {
        setPasswordError("请输入房间密码");
        return;
      }
      setPasswordError(null);
      setError(null);
      void performJoin(password);
    },
    [password, performJoin],
  );

  const handleRefreshMembers = useCallback(() => {
    setNotice(null);
    void performJoin(undefined);
  }, [performJoin]);

  const handleCopyShareLink = useCallback(async () => {
    if (!room) return;
    setNotice(null);
    setError(null);
    const url = new URL(
      `/room/${encodeURIComponent(room.id)}`,
      window.location.origin,
    );
    const includePassword = room.hasPassword && password !== "";
    if (includePassword) {
      url.searchParams.set("password", password);
    }
    const link = url.toString();
    try {
      await navigator.clipboard.writeText(link);
      setNotice(
        includePassword
          ? "已复制含密码的分享链接，请只分享给可信成员"
          : "已复制分享链接",
      );
    } catch {
      window.prompt("复制分享链接", link);
    }
  }, [password, room]);

  const handleResetPassword = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!room) return;
      const nextPassword = newPassword;
      if (nextPassword !== "") {
        if (
          nextPassword.length < ROOM_LIMITS.passwordMin ||
          nextPassword.length > ROOM_LIMITS.passwordMax
        ) {
          setError(
            `房间密码长度需为 ${ROOM_LIMITS.passwordMin}–${ROOM_LIMITS.passwordMax} 个字符`,
          );
          return;
        }
      }

      setResettingPassword(true);
      setError(null);
      setNotice(null);
      try {
        const result = await actions.room.resetPassword({
          roomId: room.id,
          password: nextPassword === "" ? null : nextPassword,
        });
        if (result.error) {
          setError(result.error.message);
          return;
        }
        setRoom(result.data.room);
        setNewPassword("");
        if (nextPassword === "") {
          setPassword("");
          setNotice("已移除房间密码");
        } else {
          setPassword(nextPassword);
          setNotice("房间密码已更新，分享链接将使用新密码");
        }
      } catch (resetError) {
        setError(
          resetError instanceof Error
            ? resetError.message
            : "重置房间密码失败，请重试",
        );
      } finally {
        setResettingPassword(false);
      }
    },
    [newPassword, room],
  );

  const sendChatText = useCallback(
    (raw: string) => {
      const text = raw.trim();
      if (!text) return false;
      if (text.length > 2000) {
        setError("聊天内容不能超过 2000 个字符");
        return false;
      }
      return sendPacket({ type: "chat", text });
    },
    [sendPacket],
  );

  const handleSendChat = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (sendChatText(chatText)) setChatText("");
    },
    [chatText, sendChatText],
  );

  const handleCloseSpotlight = useCallback(() => {
    setSpotlightUserId(null);
  }, []);

  const handleSelectSpotlight = useCallback((userId: string) => {
    setSpotlightUserId(userId);
  }, []);

  const handleLeave = useCallback(() => {
    if (!window.confirm("确定要离开房间吗？")) return;
    leavingRef.current = true;
    if (!sendPacket({ type: "leave" })) {
      window.location.assign("/room");
      return;
    }
    window.setTimeout(() => {
      if (socketRef.current) {
        try {
          socketRef.current.close();
        } catch {
          // Ignore already-closed sockets.
        }
      }
      window.location.assign("/room");
    }, 1500);
  }, [sendPacket]);

  const handleSetAdmin = useCallback(
    (userId: string) => {
      if (!window.confirm("确定将管理员转移给该成员吗？")) return;
      sendPacket({ type: "set-admin", userId });
    },
    [sendPacket],
  );

  const handleCloseRoom = useCallback(() => {
    if (!window.confirm("确定关闭房间吗？所有成员将被移出且房间不可恢复。")) {
      return;
    }
    sendPacket({ type: "close-room" });
  }, [sendPacket]);

  const toggleMutedPeer = useCallback((userId: string) => {
    setMutedPeers((previous) => {
      const next = new Set(previous);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  }, []);

  const toggleHiddenPeer = useCallback((userId: string) => {
    setHiddenPeers((previous) => {
      const next = new Set(previous);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  }, []);

  if (!room) {
    return (
      <DashboardShell
        links={links}
        user={user}
        returnTo={returnTo}
        versionId={versionId}
        background={<GridBackground />}
      >
        <section className="mt-8 max-w-5xl space-y-5 md:mt-0">
          <header className="flex items-center justify-between gap-4">
            <h1 className="text-2xl font-semibold">房间不存在</h1>
            <BackToList />
          </header>
          <div className="rounded-xl border bg-background p-5 text-sm text-muted-foreground shadow-sm">
            该房间不存在或链接有误。
          </div>
        </section>
      </DashboardShell>
    );
  }

  if (room.status === "closed") {
    return (
      <DashboardShell
        links={links}
        user={user}
        returnTo={returnTo}
        versionId={versionId}
        background={<GridBackground />}
      >
        <section className="mt-8 max-w-5xl space-y-5 md:mt-0">
          <header className="flex items-center justify-between gap-4">
            <div>
              <h1 className="text-2xl font-semibold">{room.name}</h1>
              <p className="mt-1 text-sm text-muted-foreground">
                {closedReasonLabel(closedReason)}
              </p>
            </div>
            <BackToList />
          </header>
          <div className="rounded-xl border bg-background p-5 text-sm text-muted-foreground shadow-sm">
            该房间已于{" "}
            {room.closedAt ? formatGmt8(room.closedAt) : "未知时间"} 关闭。
          </div>
        </section>
      </DashboardShell>
    );
  }

  const isAdmin = Boolean(
    membership && room.adminUserId === membership.userId,
  );
  const sharePath = `/room/${encodeURIComponent(room.id)}${
    room.hasPassword && password !== ""
      ? `?password=${encodeURIComponent("•".repeat(Math.min(password.length, 12)))}`
      : ""
  }`;
  const hasLocalVideoTrack =
    (media.localStream?.getVideoTracks().length ?? 0) > 0;
  const hasLocalAudioTrack =
    (media.localStream?.getAudioTracks().length ?? 0) > 0;

  const selfParticipant: ParticipantView | null = membership
    ? (participants.find((item) => item.userId === membership.userId) ?? {
        ...membership,
        online: true,
      })
    : null;
  const otherOnlineParticipants = participants
    .filter((item) => item.online === true && item.userId !== membership?.userId)
    .sort((left, right) => left.joinOrder - right.joinOrder);
  const tileParticipants = membership
    ? [selfParticipant!, ...otherOnlineParticipants]
    : [];

  const videoTiles: VideoTileData[] = tileParticipants.map((participant) => {
    const isLocal = participant.userId === membership?.userId;
    const remoteState = media.remoteMedia[participant.userId];
    return {
      userId: participant.userId,
      email: participant.email,
      isLocal,
      stream: isLocal
        ? media.localStream
        : (media.remoteStreams[participant.userId] ?? null),
      cameraOn: isLocal
        ? media.localCameraOn
        : (remoteState?.camera ?? true),
      microphoneOn: isLocal
        ? media.localMicOn
        : (remoteState?.microphone ?? true),
      muted: mutedPeers.has(participant.userId),
      videoHidden: hiddenPeers.has(participant.userId),
      connectionState: isLocal
        ? undefined
        : media.peerStates[participant.userId],
    };
  });

  return (
    <DashboardShell
      links={links}
      user={user}
      returnTo={returnTo}
      versionId={versionId}
      background={<GridBackground />}
    >
      <section className="mt-8 max-w-7xl space-y-5 md:mt-0">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold">{room.name}</h1>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <Users className="size-3.5" />
                {room.participantCount}/{room.maxParticipants} 人
              </span>
              <span>·</span>
              <span className="inline-flex items-center gap-1">
                {room.hasPassword ? (
                  <>
                    <Lock className="size-3.5" />
                    有密码
                  </>
                ) : (
                  "无密码"
                )}
              </span>
              <span>·</span>
              <span>创建者：{room.creatorEmail ?? "未知"}</span>
              {membership ? (
                <>
                  <span>·</span>
                  <span
                    className={
                      socketStatus === "connected"
                        ? "text-emerald-700"
                        : socketStatus === "reconnecting" ||
                            socketStatus === "connecting"
                          ? "text-amber-700"
                          : "text-muted-foreground"
                    }
                  >
                    {socketStatusLabel(socketStatus)}
                  </span>
                </>
              ) : null}
              {qualityPolicy ? (
                <>
                  <span>·</span>
                  <span>
                    视频 {qualityPolicy.maxResolution}
                    {qualityPolicy.mode === "forced" ? "（强制）" : "（自适应）"}
                  </span>
                </>
              ) : null}
            </p>
          </div>
          <BackToList />
        </header>

        {notice ? (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
            {notice}
          </div>
        ) : null}
        {error ? (
          <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
            {error}
          </div>
        ) : null}

        {!membership ? (
          needsPassword ? (
            <form
              onSubmit={handlePasswordSubmit}
              className="rounded-xl border bg-background p-5 shadow-sm"
            >
              <div className="flex items-center gap-2">
                <Lock className="size-4 text-muted-foreground" />
                <h2 className="text-lg font-semibold">需要房间密码</h2>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                输入密码后即可加入房间；分享链接可携带该密码。
              </p>
              <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
                <label className="flex flex-1 flex-col gap-1.5">
                  <span className="text-xs font-semibold text-muted-foreground">
                    房间密码
                  </span>
                  <Input
                    type="password"
                    autoComplete="off"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder="请输入房间密码"
                    disabled={joining}
                    aria-invalid={passwordError ? true : undefined}
                  />
                </label>
                <Button type="submit" disabled={joining}>
                  {joining ? (
                    <>
                      <Loader2 className="animate-spin" />
                      验证中...
                    </>
                  ) : (
                    "验证并加入"
                  )}
                </Button>
              </div>
              {passwordError ? (
                <p className="mt-2 text-xs text-destructive">{passwordError}</p>
              ) : null}
            </form>
          ) : (
            <div className="rounded-xl border bg-background p-5 shadow-sm">
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                {joining || !error ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    正在加入房间...
                  </>
                ) : (
                  <>
                    <Lock className="size-4" />
                    尚未加入房间
                  </>
                )}
              </div>
              {!joining && error ? (
                <div className="mt-4">
                  <Button
                    type="button"
                    onClick={() =>
                      void performJoin(initialPassword ?? undefined)
                    }
                  >
                    重试加入
                  </Button>
                </div>
              ) : null}
            </div>
          )
        ) : (
          <>
            <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px] xl:items-start">
              <div className="space-y-3 rounded-xl border bg-background p-4 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <Video className="size-4 text-muted-foreground" />
                    <span>视频画面</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {media.localStream ? (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant={
                            media.localCameraOn ? "outline" : "destructive"
                          }
                          onClick={media.toggleCamera}
                          disabled={!hasLocalVideoTrack}
                        >
                          {media.localCameraOn ? (
                            <Video />
                          ) : (
                            <VideoOff />
                          )}
                          {media.localCameraOn ? "关闭摄像头" : "开启摄像头"}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant={media.localMicOn ? "outline" : "destructive"}
                          onClick={media.toggleMic}
                          disabled={!hasLocalAudioTrack}
                        >
                          {media.localMicOn ? <Mic /> : <MicOff />}
                          {media.localMicOn ? "静音" : "取消静音"}
                        </Button>
                      </>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={media.retryLocalMedia}
                        disabled={media.mediaLoading}
                      >
                        {media.mediaLoading ? (
                          <Loader2 className="animate-spin" />
                        ) : (
                          <Video />
                        )}
                        {media.mediaLoading ? "请求设备中..." : "开启音视频"}
                      </Button>
                    )}
                  </div>
                </div>

                {media.mediaError ? (
                  <p className="text-xs text-amber-700">{media.mediaError}</p>
                ) : null}

                {isMobile && spotlightUserId ? (
                  <div
                    className="flex w-full items-center justify-center rounded-xl border border-dashed bg-muted/20 text-sm text-muted-foreground"
                    style={{ aspectRatio: videoAspectRatioCss(aspectRatio) }}
                  >
                    放大查看中...
                  </div>
                ) : (
                  <VideoGrid
                    tiles={videoTiles}
                    aspectRatio={aspectRatio}
                    spotlightUserId={isMobile ? null : spotlightUserId}
                    onSpotlight={setSpotlightUserId}
                    onToggleMute={toggleMutedPeer}
                    onToggleVideoHidden={toggleHiddenPeer}
                  />
                )}
              </div>

              <div className="flex flex-col rounded-xl border bg-background p-4 shadow-sm xl:sticky xl:top-4">
                <div className="flex items-center gap-2">
                  <MessageSquare className="size-4 text-muted-foreground" />
                  <h2 className="text-lg font-semibold">文字聊天</h2>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  聊天记录仅保存在房间内存中，房间关闭或服务重启后会消失。
                </p>

                <div className="mt-3 h-96 overflow-y-auto rounded-lg border bg-muted/20 p-3 xl:h-120">
                  {messages.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      还没有消息，打个招呼吧。
                    </p>
                  ) : (
                    <ul className="space-y-3">
                      {messages.map((message) => {
                        const mine = message.fromUserId === membership.userId;
                        return (
                          <li
                            key={message.id}
                            className={`flex flex-col gap-1 ${
                              mine ? "items-end" : "items-start"
                            }`}
                          >
                            <div className="flex items-center gap-2 text-xs text-muted-foreground">
                              <span>{mine ? "我" : message.fromEmail}</span>
                              <span>{formatTimeGmt8(message.sentAt)}</span>
                            </div>
                            <div
                              className={`max-w-[85%] rounded-lg px-3 py-2 text-sm wrap-break-word whitespace-pre-wrap ${
                                mine
                                  ? "bg-primary text-primary-foreground"
                                  : "border bg-background"
                              }`}
                            >
                              {message.text}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  <div ref={messageEndRef} />
                </div>

                <form
                  onSubmit={handleSendChat}
                  className="mt-3 flex items-end gap-2"
                >
                  <Input
                    value={chatText}
                    onChange={(event) => setChatText(event.target.value)}
                    maxLength={2000}
                    placeholder={
                      socketStatus === "connected"
                        ? "输入消息..."
                        : "正在连接聊天服务..."
                    }
                    disabled={socketStatus !== "connected"}
                  />
                  <Button
                    type="submit"
                    disabled={
                      socketStatus !== "connected" || chatText.trim() === ""
                    }
                  >
                    <Send />
                    发送
                  </Button>
                </form>
              </div>
            </div>

            <div className="rounded-xl border bg-background shadow-sm">
              <div
                className="flex border-b"
                role="tablist"
                aria-label="房间面板"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={bottomTab === "manage"}
                  onClick={() => setBottomTab("manage")}
                  className={`flex-1 px-4 py-3 text-sm font-medium transition-colors ${
                    bottomTab === "manage"
                      ? "border-b-2 border-primary text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  房间管理
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={bottomTab === "members"}
                  onClick={() => setBottomTab("members")}
                  className={`flex-1 px-4 py-3 text-sm font-medium transition-colors ${
                    bottomTab === "members"
                      ? "border-b-2 border-primary text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  成员列表（{participants.length}）
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={bottomTab === "debug"}
                  onClick={() => setBottomTab("debug")}
                  className={`flex-1 px-4 py-3 text-sm font-medium transition-colors ${
                    bottomTab === "debug"
                      ? "border-b-2 border-primary text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  调试信息
                </button>
              </div>

              <div className="p-5" role="tabpanel">
                {bottomTab === "manage" ? (
                  <div className="space-y-5">
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <h2 className="text-lg font-semibold">分享房间</h2>
                          <p className="mt-1 text-xs text-muted-foreground">
                            已加入的成员可以复制链接邀请其他人。
                          </p>
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => void handleCopyShareLink()}
                        >
                          <Copy />
                          复制分享链接
                        </Button>
                      </div>

                      <div className="mt-3 rounded-lg border bg-muted/30 px-3 py-2 font-mono text-xs break-all text-muted-foreground">
                        {sharePath}
                      </div>

                      {room.hasPassword ? (
                        <div className="mt-3">
                          <label className="flex flex-col gap-1.5">
                            <span className="text-xs font-semibold text-muted-foreground">
                              分享密码
                            </span>
                            <Input
                              type="password"
                              autoComplete="off"
                              value={password}
                              onChange={(event) =>
                                setPassword(event.target.value)
                              }
                              placeholder="输入房间密码后可生成带密码的分享链接"
                            />
                          </label>
                          <p className="mt-2 text-xs text-amber-700">
                            带密码的链接会包含房间密码，请只分享给可信成员。
                          </p>
                        </div>
                      ) : null}
                    </div>

                    {isAdmin ? (
                      <form
                        onSubmit={handleResetPassword}
                        className="border-t pt-4"
                      >
                        <h3 className="text-sm font-semibold">
                          管理员设置 · 重置密码
                        </h3>
                        <p className="mt-1 text-xs text-muted-foreground">
                          忘记原密码时可以设置新密码或移除密码；留空表示移除密码。
                        </p>
                        <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end">
                          <label className="flex flex-1 flex-col gap-1.5">
                            <span className="text-xs font-semibold text-muted-foreground">
                              新密码（{ROOM_LIMITS.passwordMin}–
                              {ROOM_LIMITS.passwordMax} 位）
                            </span>
                            <Input
                              type="password"
                              autoComplete="new-password"
                              value={newPassword}
                              onChange={(event) =>
                                setNewPassword(event.target.value)
                              }
                              maxLength={ROOM_LIMITS.passwordMax}
                              placeholder="留空表示移除房间密码"
                              disabled={resettingPassword}
                            />
                          </label>
                          <Button type="submit" disabled={resettingPassword}>
                            {resettingPassword ? (
                              <>
                                <Loader2 className="animate-spin" />
                                保存中...
                              </>
                            ) : (
                              "更新密码"
                            )}
                          </Button>
                        </div>
                      </form>
                    ) : null}

                    <div className="flex flex-wrap items-center gap-2 border-t pt-4">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleLeave}
                      >
                        <LogOut />
                        离开房间
                      </Button>
                      {isAdmin ? (
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          onClick={handleCloseRoom}
                        >
                          <Power />
                          关闭房间
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ) : bottomTab === "members" ? (
                  <div>
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <h2 className="text-lg font-semibold">房间成员</h2>
                        <p className="mt-1 text-xs text-muted-foreground">
                          共 {participants.length} 人（按进入顺序排序）
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleRefreshMembers}
                        disabled={joining}
                      >
                        <RefreshCw
                          className={joining ? "animate-spin" : undefined}
                        />
                        刷新
                      </Button>
                    </div>

                    <ul className="mt-4 divide-y rounded-lg border">
                      {participants.map((participant) => {
                        const isMe = participant.userId === membership.userId;
                        const online = participant.online === true;
                        return (
                          <li
                            key={participant.userId}
                            className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                          >
                            <div className="flex min-w-0 items-center gap-3">
                              <div className="relative shrink-0">
                                <RoomAvatar
                                  email={participant.email}
                                  className="size-8"
                                />
                                <span
                                  title={online ? "在线" : "离线"}
                                  className={`absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-background ${
                                    online
                                      ? "bg-emerald-500"
                                      : "bg-muted-foreground/30"
                                  }`}
                                />
                              </div>
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="truncate text-sm font-medium">
                                    {participant.email}
                                  </span>
                                  {isMe ? (
                                    <span className="rounded-full border px-2 py-0.5 text-xs text-muted-foreground">
                                      我
                                    </span>
                                  ) : null}
                                  {participant.role === "admin" ? (
                                    <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs text-amber-800">
                                      <Crown className="size-3" />
                                      管理员
                                    </span>
                                  ) : null}
                                </div>
                                <div className="mt-0.5 text-xs text-muted-foreground">
                                  {online ? "在线" : "离线"} · 第{" "}
                                  {participant.joinOrder} 位 · 加入于{" "}
                                  {formatGmt8(participant.joinedAt)}
                                </div>
                              </div>
                            </div>

                            {isAdmin && !isMe ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                onClick={() =>
                                  handleSetAdmin(participant.userId)
                                }
                                disabled={socketStatus !== "connected"}
                              >
                                <Crown />
                                设为管理员
                              </Button>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : (
                  <RoomDebugPanel
                    participants={participants}
                    socketStatus={socketStatusLabel(socketStatus)}
                    mediaError={media.mediaError}
                    generalError={error}
                  />
                )}
              </div>
            </div>

            {isMobile && spotlightUserId ? (
              <MobileRoomOverlay
                tiles={videoTiles}
                spotlightUserId={spotlightUserId}
                aspectRatio={aspectRatio}
                onClose={handleCloseSpotlight}
                onSpotlight={handleSelectSpotlight}
                messages={messages}
                selfUserId={membership.userId}
                chatConnected={socketStatus === "connected"}
                onSendChat={sendChatText}
                localMicOn={media.localMicOn}
                localCameraOn={media.localCameraOn}
                hasLocalAudioTrack={hasLocalAudioTrack}
                hasLocalVideoTrack={hasLocalVideoTrack}
                onToggleMic={media.toggleMic}
                onToggleCamera={media.toggleCamera}
              />
            ) : null}
          </>
        )}
      </section>
    </DashboardShell>
  );
}
