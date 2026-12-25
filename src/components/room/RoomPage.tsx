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
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";

import type { NavLink } from "@/components/AppSidebar";
import { DashboardShell } from "@/components/DashboardShell";
import { RoomAvatar } from "@/components/room/RoomAvatar";
import { RoomDebugPanel } from "@/components/room/RoomDebugPanel";
import { VideoGrid, type VideoTileData } from "@/components/room/VideoGrid";
import {
  useRoomMedia,
  type RoomDebugInfo,
} from "@/components/room/useRoomMedia";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
  links: NavLink[];
  user: { email: string };
  returnTo: string;
  room: RoomSummary | null;
  participants: RoomParticipant[];
  membership: RoomParticipant | null;
  requiresPassword: boolean;
  initialPassword: string | null;
  passwordError: string | null;
  debugEnabled: boolean;
}

type ParticipantView = RoomParticipant & { online?: boolean };

type SocketStatus =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "closed";

type BottomTab = "manage" | "members" | "debug";

const GMT8_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const TIME_GMT8_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const AUDIO_LEVELS_STORAGE_KEY = "room:audio-levels";

function formatGmt8(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return GMT8_FORMATTER.format(date);
}

function formatTimeGmt8(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return TIME_GMT8_FORMATTER.format(date);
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

interface ChatMessagesProps {
  messages: ChatMessage[];
  selfUserId: string;
}

const ChatMessages = memo(function ChatMessages({
  messages,
  selfUserId,
}: ChatMessagesProps) {
  if (messages.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">还没有消息，打个招呼吧。</p>
    );
  }
  return (
    <ul className="space-y-3">
      {messages.map((message) => {
        const mine = message.fromUserId === selfUserId;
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
  );
});

interface ChatPanelProps {
  messages: ChatMessage[];
  selfUserId: string;
  connected: boolean;
  onSend: (text: string) => boolean;
}

const ChatPanel = memo(function ChatPanel({
  messages,
  selfUserId,
  connected,
  onSend,
}: ChatPanelProps) {
  const [chatText, setChatText] = useState("");
  const messageEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    messageEndRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (onSend(chatText)) {
      setChatText("");
    }
  };

  return (
    <div className="flex flex-col rounded-xl border bg-background p-4 shadow-sm xl:sticky xl:top-4">
      <div className="flex items-center gap-2">
        <MessageSquare className="size-4 text-muted-foreground" />
        <h2 className="text-lg font-semibold">文字聊天</h2>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        聊天记录仅保存在房间内存中，房间关闭或服务重启后会消失。
      </p>

      <div className="mt-3 h-96 overflow-y-auto rounded-lg border bg-muted/20 p-3 xl:h-120">
        <ChatMessages messages={messages} selfUserId={selfUserId} />
        <div ref={messageEndRef} />
      </div>

      <form onSubmit={handleSubmit} className="mt-3 flex items-end gap-2">
        <Input
          value={chatText}
          onChange={(event) => setChatText(event.target.value)}
          maxLength={2000}
          placeholder={
            connected ? "输入消息..." : "正在连接聊天服务..."
          }
          disabled={!connected}
        />
        <Button
          type="submit"
          disabled={!connected || chatText.trim() === ""}
        >
          <Send />
          发送
        </Button>
      </form>
    </div>
  );
});

interface JoinPasswordFormProps {
  joining: boolean;
  passwordError: string | null;
  onSubmit: (password: string) => void;
}

const JoinPasswordForm = memo(function JoinPasswordForm({
  joining,
  passwordError,
  onSubmit,
}: JoinPasswordFormProps) {
  const [password, setPassword] = useState("");

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(password);
      }}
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
  );
});

interface ManageTabProps {
  room: RoomSummary;
  isAdmin: boolean;
  initialPassword: string | null;
  debugEnabled: boolean;
  audioLevelsEnabled: boolean;
  onAudioLevelsChange: (enabled: boolean) => void;
  onPasswordChanged: (password: string) => void;
  onRoomUpdated: (room: RoomSummary) => void;
  onNotice: (message: string | null) => void;
  onError: (message: string | null) => void;
  onLeave: () => void;
  onCloseRoom: () => void;
}

const ManageTab = memo(function ManageTab({
  room,
  isAdmin,
  initialPassword,
  debugEnabled,
  audioLevelsEnabled,
  onAudioLevelsChange,
  onPasswordChanged,
  onRoomUpdated,
  onNotice,
  onError,
  onLeave,
  onCloseRoom,
}: ManageTabProps) {
  const [password, setPassword] = useState(initialPassword ?? "");
  const [newPassword, setNewPassword] = useState("");
  const [resettingPassword, setResettingPassword] = useState(false);

  useEffect(() => {
    if (initialPassword) setPassword(initialPassword);
  }, [initialPassword]);

  const shareParams: string[] = [];
  if (room.hasPassword && password !== "") {
    shareParams.push(
      `password=${encodeURIComponent("•".repeat(Math.min(password.length, 12)))}`,
    );
  }
  if (debugEnabled) {
    shareParams.push("debug=1");
  }
  const sharePath = `/room/${encodeURIComponent(room.id)}${
    shareParams.length > 0 ? `?${shareParams.join("&")}` : ""
  }`;

  const handleCopyShareLink = async () => {
    onNotice(null);
    onError(null);
    const url = new URL(
      `/room/${encodeURIComponent(room.id)}`,
      window.location.origin,
    );
    const includePassword = room.hasPassword && password !== "";
    if (includePassword) {
      url.searchParams.set("password", password);
    }
    if (debugEnabled) {
      url.searchParams.set("debug", "1");
    }
    const link = url.toString();
    try {
      await navigator.clipboard.writeText(link);
      onNotice(
        includePassword
          ? "已复制含密码的分享链接，请只分享给可信成员"
          : "已复制分享链接",
      );
    } catch {
      window.prompt("复制分享链接", link);
    }
  };

  const handleResetPassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nextPassword = newPassword;
    if (nextPassword !== "") {
      if (
        nextPassword.length < ROOM_LIMITS.passwordMin ||
        nextPassword.length > ROOM_LIMITS.passwordMax
      ) {
        onError(
          `房间密码长度需为 ${ROOM_LIMITS.passwordMin}–${ROOM_LIMITS.passwordMax} 个字符`,
        );
        return;
      }
    }

    setResettingPassword(true);
    onError(null);
    onNotice(null);
    try {
      const result = await actions.room.resetPassword({
        roomId: room.id,
        password: nextPassword === "" ? null : nextPassword,
      });
      if (result.error) {
        onError(result.error.message);
        return;
      }
      onRoomUpdated(result.data.room);
      setNewPassword("");
      onPasswordChanged(nextPassword);
      if (nextPassword === "") {
        setPassword("");
        onNotice("已移除房间密码");
      } else {
        setPassword(nextPassword);
        onNotice("房间密码已更新，分享链接将使用新密码");
      }
    } catch (resetError) {
      onError(
        resetError instanceof Error
          ? resetError.message
          : "重置房间密码失败，请重试",
      );
    } finally {
      setResettingPassword(false);
    }
  };

  return (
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
                onChange={(event) => setPassword(event.target.value)}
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
        <form onSubmit={handleResetPassword} className="border-t pt-4">
          <h3 className="text-sm font-semibold">管理员设置 · 重置密码</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            忘记原密码时可以设置新密码或移除密码；留空表示移除密码。
          </p>
          <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end">
            <label className="flex flex-1 flex-col gap-1.5">
              <span className="text-xs font-semibold text-muted-foreground">
                新密码（{ROOM_LIMITS.passwordMin}–{ROOM_LIMITS.passwordMax} 位）
              </span>
              <Input
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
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

      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        <div>
          <h3 className="text-sm font-semibold">语音活动显示</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            关闭后不再分析或显示任何人的音量指示（不影响音频通话）。
          </p>
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={audioLevelsEnabled}
            onChange={(event) => onAudioLevelsChange(event.target.checked)}
          />
          显示音量
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t pt-4">
        <Button type="button" variant="outline" size="sm" onClick={onLeave}>
          <LogOut />
          离开房间
        </Button>
        {isAdmin ? (
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={onCloseRoom}
          >
            <Power />
            关闭房间
          </Button>
        ) : null}
      </div>
    </div>
  );
});

interface MembersTabProps {
  participants: ParticipantView[];
  membershipUserId: string;
  isAdmin: boolean;
  socketStatus: SocketStatus;
  joining: boolean;
  onRefresh: () => void;
  onSetAdmin: (userId: string) => void;
}

const MembersTab = memo(function MembersTab({
  participants,
  membershipUserId,
  isAdmin,
  socketStatus,
  joining,
  onRefresh,
  onSetAdmin,
}: MembersTabProps) {
  return (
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
          onClick={onRefresh}
          disabled={joining}
        >
          <RefreshCw className={joining ? "animate-spin" : undefined} />
          刷新
        </Button>
      </div>

      <ul className="mt-4 divide-y rounded-lg border">
        {participants.map((participant) => {
          const isMe = participant.userId === membershipUserId;
          const online = participant.online === true;
          return (
            <li
              key={participant.userId}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <div className="flex min-w-0 items-center gap-3">
                <div className="relative shrink-0">
                  <RoomAvatar email={participant.email} className="size-8" />
                  <span
                    title={online ? "在线" : "离线"}
                    className={`absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-background ${
                      online ? "bg-emerald-500" : "bg-muted-foreground/30"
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
                    {online ? "在线" : "离线"} · 第 {participant.joinOrder} 位
                    · 加入于 {formatGmt8(participant.joinedAt)}
                  </div>
                </div>
              </div>

              {isAdmin && !isMe ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => onSetAdmin(participant.userId)}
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
  );
});

interface RoomTabsProps {
  debugEnabled: boolean;
  onDebugActiveChange: (active: boolean) => void;
  room: RoomSummary;
  isAdmin: boolean;
  joinPassword: string | null;
  onPasswordChanged: (password: string) => void;
  onRoomUpdated: (room: RoomSummary) => void;
  onNotice: (message: string | null) => void;
  onError: (message: string | null) => void;
  onLeave: () => void;
  onCloseRoom: () => void;
  participants: ParticipantView[];
  membershipUserId: string;
  socketStatus: SocketStatus;
  joining: boolean;
  onRefreshMembers: () => void;
  onSetAdmin: (userId: string) => void;
  subscribeDebugInfo: (listener: () => void) => () => void;
  getDebugInfo: () => RoomDebugInfo;
  mediaError: string | null;
  generalError: string | null;
  audioLevelsEnabled: boolean;
  onAudioLevelsChange: (enabled: boolean) => void;
}

const RoomTabs = memo(function RoomTabs({
  debugEnabled,
  onDebugActiveChange,
  room,
  isAdmin,
  joinPassword,
  onPasswordChanged,
  onRoomUpdated,
  onNotice,
  onError,
  onLeave,
  onCloseRoom,
  participants,
  membershipUserId,
  socketStatus,
  joining,
  onRefreshMembers,
  onSetAdmin,
  subscribeDebugInfo,
  getDebugInfo,
  mediaError,
  generalError,
  audioLevelsEnabled,
  onAudioLevelsChange,
}: RoomTabsProps) {
  const [bottomTab, setBottomTab] = useState<BottomTab>("manage");
  const activeTab: BottomTab =
    !debugEnabled && bottomTab === "debug" ? "manage" : bottomTab;

  useEffect(() => {
    onDebugActiveChange(debugEnabled && activeTab === "debug");
  }, [activeTab, debugEnabled, onDebugActiveChange]);

  useEffect(() => {
    return () => onDebugActiveChange(false);
  }, [onDebugActiveChange]);

  const tabClass = (tab: BottomTab) =>
    `flex-1 px-4 py-3 text-sm font-medium transition-colors ${
      activeTab === tab
        ? "border-b-2 border-primary text-foreground"
        : "text-muted-foreground hover:text-foreground"
    }`;

  return (
    <div className="rounded-xl border bg-background shadow-sm">
      <div className="flex border-b" role="tablist" aria-label="房间面板">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "manage"}
          onClick={() => setBottomTab("manage")}
          className={tabClass("manage")}
        >
          房间管理
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "members"}
          onClick={() => setBottomTab("members")}
          className={tabClass("members")}
        >
          成员列表（{participants.length}）
        </button>
        {debugEnabled ? (
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "debug"}
            onClick={() => setBottomTab("debug")}
            className={tabClass("debug")}
          >
            调试信息
          </button>
        ) : null}
      </div>

      <div className="p-5" role="tabpanel">
        {activeTab === "manage" ? (
          <ManageTab
            room={room}
            isAdmin={isAdmin}
            initialPassword={joinPassword}
            debugEnabled={debugEnabled}
            audioLevelsEnabled={audioLevelsEnabled}
            onAudioLevelsChange={onAudioLevelsChange}
            onPasswordChanged={onPasswordChanged}
            onRoomUpdated={onRoomUpdated}
            onNotice={onNotice}
            onError={onError}
            onLeave={onLeave}
            onCloseRoom={onCloseRoom}
          />
        ) : activeTab === "members" ? (
          <MembersTab
            participants={participants}
            membershipUserId={membershipUserId}
            isAdmin={isAdmin}
            socketStatus={socketStatus}
            joining={joining}
            onRefresh={onRefreshMembers}
            onSetAdmin={onSetAdmin}
          />
        ) : (
          <RoomDebugPanel
            subscribeDebugInfo={subscribeDebugInfo}
            getDebugInfo={getDebugInfo}
            participants={participants}
            socketStatus={socketStatusLabel(socketStatus)}
            mediaError={mediaError}
            generalError={generalError}
          />
        )}
      </div>
    </div>
  );
});

type RoomPageContentProps = Omit<
  RoomPageProps,
  "links" | "user" | "returnTo"
>;

export function RoomPage(props: RoomPageProps) {
  const { links, user, returnTo, ...contentProps } = props;
  return (
    <DashboardShell links={links} user={user} returnTo={returnTo}>
      <RoomPageContent {...contentProps} />
    </DashboardShell>
  );
}

function RoomPageContent({
  room: initialRoom,
  participants: initialParticipants,
  membership: initialMembership,
  requiresPassword,
  initialPassword,
  passwordError: initialPasswordError,
  debugEnabled,
}: RoomPageContentProps) {
  const [room, setRoom] = useState<RoomSummary | null>(initialRoom);
  const [participants, setParticipants] = useState<ParticipantView[]>(
    initialParticipants,
  );
  const [membership, setMembership] = useState<RoomParticipant | null>(
    initialMembership,
  );
  const [joinPassword, setJoinPassword] = useState<string | null>(
    initialPassword,
  );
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
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [socketStatus, setSocketStatus] = useState<SocketStatus>("idle");
  const [qualityPolicy, setQualityPolicy] = useState<QualityPolicy | null>(
    null,
  );
  const [closedReason, setClosedReason] = useState<string | null>(null);
  const [debugTabActive, setDebugTabActive] = useState(false);
  const [audioLevelsEnabled, setAudioLevelsEnabled] = useState(true);
  const [spotlightUserId, setSpotlightUserId] = useState<string | null>(null);
  const [mutedPeers, setMutedPeers] = useState<Set<string>>(() => new Set());
  const [hiddenPeers, setHiddenPeers] = useState<Set<string>>(() => new Set());

  const autoJoinStarted = useRef(false);
  const socketRef = useRef<WebSocket | null>(null);
  const leavingRef = useRef(false);

  const roomId = room?.id ?? null;
  const roomStatus = room?.status ?? null;
  const membershipUserId = membership?.userId ?? null;

  useEffect(() => {
    try {
      if (window.localStorage.getItem(AUDIO_LEVELS_STORAGE_KEY) === "off") {
        setAudioLevelsEnabled(false);
      }
    } catch {
      // Ignore storage failures.
    }
  }, []);

  const handleAudioLevelsChange = useCallback((enabled: boolean) => {
    setAudioLevelsEnabled(enabled);
    try {
      window.localStorage.setItem(
        AUDIO_LEVELS_STORAGE_KEY,
        enabled ? "on" : "off",
      );
    } catch {
      // Ignore storage failures.
    }
  }, []);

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
    debugActive: debugEnabled && debugTabActive,
    audioLevelsEnabled,
    qualityPolicy,
    sendPacket,
  });
  const mediaRef = useRef(media);
  mediaRef.current = media;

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
          setJoinPassword(passwordValue);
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

  const handleJoinPasswordSubmit = useCallback(
    (value: string) => {
      if (value === "") {
        setPasswordError("请输入房间密码");
        return;
      }
      setPasswordError(null);
      setError(null);
      void performJoin(value);
    },
    [performJoin],
  );

  const handleRefreshMembers = useCallback(() => {
    setNotice(null);
    void performJoin(undefined);
  }, [performJoin]);

  const handleSendChat = useCallback(
    (text: string): boolean => {
      const trimmed = text.trim();
      if (!trimmed) return true;
      if (trimmed.length > 2000) {
        setError("聊天内容不能超过 2000 个字符");
        return false;
      }
      return sendPacket({ type: "chat", text: trimmed });
    },
    [sendPacket],
  );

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

  const tileParticipants = useMemo<ParticipantView[]>(() => {
    if (!membership) return [];
    const selfParticipant: ParticipantView =
      participants.find((item) => item.userId === membership.userId) ?? {
        ...membership,
        online: true,
      };
    const others = participants
      .filter(
        (item) => item.online === true && item.userId !== membership.userId,
      )
      .sort((left, right) => left.joinOrder - right.joinOrder);
    return [selfParticipant, ...others];
  }, [membership, participants]);

  const videoTiles = useMemo<VideoTileData[]>(
    () =>
      tileParticipants.map((participant) => {
        const isLocal = participant.userId === membership?.userId;
        const remoteState = media.remoteMedia[participant.userId];
        const microphoneOn = isLocal
          ? media.localMicOn
          : (remoteState?.microphone ?? true);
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
          microphoneOn,
          muted: mutedPeers.has(participant.userId),
          videoHidden: hiddenPeers.has(participant.userId),
          connectionState: isLocal
            ? undefined
            : media.peerStates[participant.userId],
        };
      }),
    [
      tileParticipants,
      membership,
      media.remoteMedia,
      media.localMicOn,
      media.localCameraOn,
      media.localStream,
      media.remoteStreams,
      media.peerStates,
      mutedPeers,
      hiddenPeers,
    ],
  );

  if (!room) {
    return (
      <section className="mt-8 max-w-5xl space-y-5 md:mt-0">
        <header className="flex items-center justify-between gap-4">
          <h1 className="text-2xl font-semibold">房间不存在</h1>
          <BackToList />
        </header>
        <div className="rounded-xl border bg-background p-5 text-sm text-muted-foreground shadow-sm">
          该房间不存在或链接有误。
        </div>
      </section>
    );
  }

  if (room.status === "closed") {
    return (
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
    );
  }

  const isAdmin = Boolean(
    membership && room.adminUserId === membership.userId,
  );
  const hasLocalVideoTrack =
    (media.localStream?.getVideoTracks().length ?? 0) > 0;
  const hasLocalAudioTrack =
    (media.localStream?.getAudioTracks().length ?? 0) > 0;

  return (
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
            <JoinPasswordForm
              joining={joining}
              passwordError={passwordError}
              onSubmit={handleJoinPasswordSubmit}
            />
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

                <VideoGrid
                  tiles={videoTiles}
                  spotlightUserId={spotlightUserId}
                  subscribeAudioLevel={media.subscribeAudioLevel}
                  onSpotlight={setSpotlightUserId}
                  onToggleMute={toggleMutedPeer}
                  onToggleVideoHidden={toggleHiddenPeer}
                />
              </div>

              <ChatPanel
                messages={messages}
                selfUserId={membership.userId}
                connected={socketStatus === "connected"}
                onSend={handleSendChat}
              />
            </div>

            <RoomTabs
              debugEnabled={debugEnabled}
              onDebugActiveChange={setDebugTabActive}
              room={room}
              isAdmin={isAdmin}
              joinPassword={joinPassword}
              onPasswordChanged={setJoinPassword}
              onRoomUpdated={setRoom}
              onNotice={setNotice}
              onError={setError}
              onLeave={handleLeave}
              onCloseRoom={handleCloseRoom}
              participants={participants}
              membershipUserId={membership.userId}
              socketStatus={socketStatus}
              joining={joining}
              onRefreshMembers={handleRefreshMembers}
              onSetAdmin={handleSetAdmin}
              subscribeDebugInfo={media.subscribeDebugInfo}
              getDebugInfo={media.getDebugInfo}
              mediaError={media.mediaError}
              generalError={error}
              audioLevelsEnabled={audioLevelsEnabled}
              onAudioLevelsChange={handleAudioLevelsChange}
            />
          </>
        )}
    </section>
  );
}
