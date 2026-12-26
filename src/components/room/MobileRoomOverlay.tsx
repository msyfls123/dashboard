import { Minimize2, Send } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";

import { RoomAvatar } from "@/components/room/RoomAvatar";
import { VideoSurface, type VideoTileData } from "@/components/room/VideoGrid";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "@/components/ui/drawer";
import {
  VIDEO_ASPECT_RATIOS,
  videoAspectRatioCss,
  type VideoAspectRatioKey,
} from "@/lib/room/media";
import type { ChatMessage } from "@/lib/room/types";

interface MobileRoomOverlayProps {
  tiles: VideoTileData[];
  spotlightUserId: string;
  aspectRatio: VideoAspectRatioKey;
  onClose: () => void;
  onSpotlight: (userId: string) => void;
  messages: ChatMessage[];
  selfUserId: string;
  chatConnected: boolean;
  onSendChat: (text: string) => boolean;
}

const TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function formatTimeGmt8(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return TIME_FORMATTER.format(date);
}

function tileHasVideo(tile: VideoTileData): boolean {
  const hasLiveTrack =
    tile.stream?.getVideoTracks().some((track) => track.readyState === "live") ??
    false;
  return Boolean(tile.stream) && hasLiveTrack && tile.cameraOn && !tile.videoHidden;
}

function FittedVideoFrame({
  aspectRatio,
  children,
}: {
  aspectRatio: VideoAspectRatioKey;
  children: ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(
    null,
  );

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const measure = () => {
      const containerWidth = element.clientWidth;
      const containerHeight = element.clientHeight;
      if (!containerWidth || !containerHeight) return;
      const ratio = VIDEO_ASPECT_RATIOS[aspectRatio];
      let width = containerWidth;
      let height = containerWidth / ratio;
      if (height > containerHeight) {
        height = containerHeight;
        width = containerHeight * ratio;
      }
      const nextWidth = Math.round(width);
      const nextHeight = Math.round(height);
      setSize((previous) =>
        previous &&
        Math.abs(previous.width - nextWidth) <= 1 &&
        Math.abs(previous.height - nextHeight) <= 1
          ? previous
          : { width: nextWidth, height: nextHeight },
      );
    };
    measure();
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : null;
    observer?.observe(element);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [aspectRatio]);

  return (
    <div
      ref={containerRef}
      className="flex h-full w-full items-center justify-center overflow-hidden"
    >
      <div
        className="relative shrink-0 overflow-hidden rounded-lg bg-black"
        style={
          size
            ? { width: size.width, height: size.height }
            : { width: "100%", aspectRatio: videoAspectRatioCss(aspectRatio) }
        }
      >
        {children}
      </div>
    </div>
  );
}

function OverlayMainVideo({
  tile,
  aspectRatio,
  onClose,
}: {
  tile: VideoTileData;
  aspectRatio: VideoAspectRatioKey;
  onClose: () => void;
}) {
  const showVideo = tileHasVideo(tile);
  let placeholderText = "等待画面...";
  if (tile.videoHidden) placeholderText = "已屏蔽视频";
  else if (!tile.cameraOn) placeholderText = "摄像头已关闭";
  else if (tile.stream) placeholderText = "连接中...";

  return (
    <div className="relative flex h-full w-full items-center justify-center">
      <FittedVideoFrame aspectRatio={aspectRatio}>
        {tile.stream ? (
          <div className={`absolute inset-0 ${showVideo ? "" : "invisible"}`}>
            <VideoSurface
              stream={tile.stream}
              muted={tile.isLocal || tile.muted}
              mirrored
            />
          </div>
        ) : null}
        {!showVideo ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-linear-to-br from-neutral-800 to-neutral-950 px-4 text-center">
            <RoomAvatar email={tile.email} className="size-16 text-xl" />
            <div className="max-w-full truncate text-sm font-medium">
              {tile.isLocal ? "我" : tile.email}
            </div>
            <div className="text-xs text-white/60">{placeholderText}</div>
          </div>
        ) : null}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-linear-to-t from-black/75 via-black/30 to-transparent px-3 pt-8 pb-2">
          <div className="flex min-w-0 items-center gap-1.5 text-xs">
            <span className="truncate font-medium">
              {tile.isLocal ? "我" : tile.email}
            </span>
            {tile.isLocal ? (
              <span className="shrink-0 rounded bg-white/15 px-1.5 py-0.5 text-[10px] text-white/80">
                本地
              </span>
            ) : null}
          </div>
        </div>
      </FittedVideoFrame>

      <button
        type="button"
        onClick={onClose}
        className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-md border border-white/20 bg-black/50 px-2 py-1 text-xs text-white shadow-sm backdrop-blur transition-colors hover:bg-black/70"
      >
        <Minimize2 className="size-3.5" />
        退出放大
      </button>
    </div>
  );
}

function OverlaySideTile({
  tile,
  aspectRatio,
  onSelect,
}: {
  tile: VideoTileData;
  aspectRatio: VideoAspectRatioKey;
  onSelect: () => void;
}) {
  const showVideo = tileHasVideo(tile);
  return (
    <button
      type="button"
      onClick={onSelect}
      title={tile.isLocal ? "我" : tile.email}
      className="relative w-full shrink-0 overflow-hidden rounded-md bg-black text-left outline-none focus-visible:ring-2 focus-visible:ring-white/50"
      style={{ aspectRatio: videoAspectRatioCss(aspectRatio) }}
    >
      {tile.stream ? (
        <div className={`absolute inset-0 ${showVideo ? "" : "invisible"}`}>
          <VideoSurface
            stream={tile.stream}
            muted={tile.isLocal || tile.muted}
            mirrored
          />
        </div>
      ) : null}
      {!showVideo ? (
        <span className="absolute inset-0 flex items-center justify-center">
          <RoomAvatar email={tile.email} className="size-7 text-xs" />
        </span>
      ) : null}
      <span className="absolute inset-x-0 bottom-0 truncate bg-linear-to-t from-black/85 to-transparent px-1.5 pt-4 pb-1 text-[10px] font-medium text-white">
        {tile.isLocal ? "我" : tile.email}
      </span>
    </button>
  );
}

function MobileChatDrawer({
  messages,
  selfUserId,
  connected,
  onSend,
}: {
  messages: ChatMessage[];
  selfUserId: string;
  connected: boolean;
  onSend: (text: string) => boolean;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const element = listRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [open, messages.length]);

  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (onSend(text)) setText("");
    },
    [onSend, text],
  );

  return (
    <Drawer
      open={open}
      onOpenChange={setOpen}
      modal={false}
      swipeDirection="down"
    >
      <DrawerTrigger className="flex w-full shrink-0 flex-col items-center gap-1 border-t border-white/10 bg-black/60 px-3 pt-2 pb-1.5 text-white backdrop-blur-md">
        <span className="h-1 w-10 rounded-full bg-white/35" />
        <span className="text-[11px] text-white/75">
          即时消息
          {messages.length > 0 ? `（${messages.length}）` : ""}
        </span>
      </DrawerTrigger>

      <DrawerContent
        className="border-white/10 bg-black/85 text-white backdrop-blur-md"
        style={{ height: "calc(100dvh / 3)", maxHeight: "calc(100dvh / 3)" }}
      >
        <DrawerHeader className="gap-1 p-0 pt-2 pb-1">
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="flex w-full flex-col items-center gap-1 px-3"
          >
            <span className="h-1 w-10 rounded-full bg-white/35" />
            <DrawerTitle className="text-[11px] font-normal text-white/75">
              即时消息
              {messages.length > 0 ? `（${messages.length}）` : ""}
            </DrawerTitle>
          </button>
        </DrawerHeader>

        <div
          ref={listRef}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pt-1"
        >
          {messages.length === 0 ? (
            <p className="text-xs text-white/60">还没有消息，打个招呼吧。</p>
          ) : (
            <ul className="space-y-2">
              {messages.map((message) => {
                const mine = message.fromUserId === selfUserId;
                return (
                  <li
                    key={message.id}
                    className={`flex flex-col gap-0.5 ${
                      mine ? "items-end" : "items-start"
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-[10px] text-white/45">
                      <span>{mine ? "我" : message.fromEmail}</span>
                      <span>{formatTimeGmt8(message.sentAt)}</span>
                    </div>
                    <div
                      className={`max-w-[85%] rounded-lg px-2.5 py-1.5 text-xs wrap-break-word whitespace-pre-wrap ${
                        mine
                          ? "bg-white/20 text-white"
                          : "bg-white/10 text-white/90"
                      }`}
                    >
                      {message.text}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <form
          onSubmit={handleSubmit}
          className="flex shrink-0 items-center gap-2 px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        >
          <input
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={2000}
            placeholder={connected ? "输入消息..." : "正在连接聊天服务..."}
            disabled={!connected}
            className="h-9 min-w-0 flex-1 rounded-md border border-white/15 bg-white/10 px-3 text-sm text-white outline-none placeholder:text-white/40 focus:border-white/40 disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={!connected || text.trim() === ""}
            className="inline-flex h-9 shrink-0 items-center justify-center rounded-md border border-white/15 bg-white/10 px-3 text-white transition-colors hover:bg-white/15 disabled:opacity-40"
          >
            <Send className="size-4" />
          </button>
        </form>
      </DrawerContent>
    </Drawer>
  );
}

export function MobileRoomOverlay({
  tiles,
  spotlightUserId,
  aspectRatio,
  onClose,
  onSpotlight,
  messages,
  selfUserId,
  chatConnected,
  onSendChat,
}: MobileRoomOverlayProps) {
  const spotlightTile = tiles.find((tile) => tile.userId === spotlightUserId);
  const otherTiles = tiles.filter((tile) => tile.userId !== spotlightUserId);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  if (!spotlightTile) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="视频放大"
      className="fixed inset-0 z-50 flex h-dvh w-screen flex-col bg-black text-white"
    >
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div className="min-w-0 flex-1 p-2">
          <OverlayMainVideo
            tile={spotlightTile}
            aspectRatio={aspectRatio}
            onClose={onClose}
          />
        </div>

        {otherTiles.length > 0 ? (
          <div className="absolute inset-y-2 right-2 flex w-20 flex-col gap-2 overflow-y-auto overscroll-contain pr-0.5">
            {otherTiles.map((tile) => (
              <OverlaySideTile
                key={tile.userId}
                tile={tile}
                aspectRatio={aspectRatio}
                onSelect={() => onSpotlight(tile.userId)}
              />
            ))}
          </div>
        ) : null}
      </div>

      <MobileChatDrawer
        messages={messages}
        selfUserId={selfUserId}
        connected={chatConnected}
        onSend={onSendChat}
      />
    </div>
  );
}
