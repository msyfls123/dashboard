import {
  Eye,
  EyeOff,
  Maximize2,
  MicOff,
  Minimize2,
  VideoOff,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

import { RoomAvatar } from "@/components/room/RoomAvatar";
import { VolumeMeter } from "@/components/room/VolumeMeter";
import {
  videoAspectRatioCss,
  type VideoAspectRatioKey,
} from "@/lib/room/media";

export interface VideoTileData {
  userId: string;
  email: string;
  isLocal: boolean;
  stream: MediaStream | null;
  cameraOn: boolean;
  microphoneOn: boolean;
  muted: boolean;
  videoHidden: boolean;
  connectionState: string | undefined;
}

interface VideoGridProps {
  tiles: VideoTileData[];
  aspectRatio: VideoAspectRatioKey;
  spotlightUserId: string | null;
  onSpotlight: (userId: string | null) => void;
  onToggleMute: (userId: string) => void;
  onToggleVideoHidden: (userId: string) => void;
}

export function VideoSurface({
  stream,
  muted,
  mirrored,
}: {
  stream: MediaStream;
  muted: boolean;
  mirrored: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (video) video.muted = muted;
  }, [muted]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.srcObject !== stream) {
      video.srcObject = stream;
    }
    void video.play().catch(() => {
      // Autoplay can fail until the first user interaction; ignore here.
    });
    return () => {
      video.pause();
      if (video.srcObject === stream) {
        video.srcObject = null;
      }
    };
  }, [stream]);

  return (
    <video
      ref={videoRef}
      autoPlay
      playsInline
      muted={muted}
      className="h-full w-full object-contain"
      style={mirrored ? { transform: "scaleX(-1)" } : undefined}
    />
  );
}

function TileActionButton({
  label,
  active = false,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      className={`inline-flex size-7 items-center justify-center rounded-md border text-white shadow-sm backdrop-blur transition-colors ${
        active
          ? "border-white/40 bg-black/70 hover:bg-black/80"
          : "border-white/20 bg-black/45 hover:bg-black/65"
      }`}
    >
      {children}
    </button>
  );
}

function VideoTile({
  tile,
  aspectRatio,
  spotlight,
  compact = false,
  onSpotlight,
  onToggleMute,
  onToggleVideoHidden,
}: {
  tile: VideoTileData;
  aspectRatio: VideoAspectRatioKey;
  spotlight: boolean;
  compact?: boolean;
  onSpotlight: () => void;
  onToggleMute: () => void;
  onToggleVideoHidden: () => void;
}) {
  const hasVideoTrack =
    tile.stream?.getVideoTracks().some((track) => track.readyState === "live") ??
    false;
  const showVideo =
    Boolean(tile.stream) && hasVideoTrack && tile.cameraOn && !tile.videoHidden;

  let placeholderText = "等待画面...";
  if (tile.videoHidden) {
    placeholderText = "已屏蔽视频";
  } else if (!tile.cameraOn) {
    placeholderText = "摄像头已关闭";
  } else if (tile.stream) {
    placeholderText = "连接中...";
  }

  return (
    <div
      role="button"
      tabIndex={0}
      title={spotlight ? "点击恢复网格视图" : "点击放大该画面"}
      onClick={() => onSpotlight()}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSpotlight();
        }
      }}
      className={`group relative w-full cursor-pointer overflow-hidden rounded-xl border bg-black text-white shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-ring ${
        compact ? "shrink-0" : ""
      }`}
      style={{ aspectRatio: videoAspectRatioCss(aspectRatio) }}
    >
      {tile.stream ? (
        <div className={showVideo ? "absolute inset-0" : "hidden"}>
          <VideoSurface
            stream={tile.stream}
            muted={tile.isLocal || tile.muted}
            mirrored
          />
        </div>
      ) : null}
      {!showVideo ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-linear-to-br from-neutral-800 to-neutral-950 px-3 text-center">
          <RoomAvatar
            email={tile.email}
            className={compact ? "size-8 text-xs" : "size-14 text-lg"}
          />
          {!compact ? (
            <>
              <div className="max-w-full truncate text-sm font-medium">
                {tile.email}
              </div>
              <div className="text-xs text-white/60">{placeholderText}</div>
            </>
          ) : null}
        </div>
      ) : null}

      <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-linear-to-t from-black/75 via-black/30 to-transparent px-2.5 pt-8 pb-2">
        <div className="flex min-w-0 items-center gap-1.5 text-xs">
          <span className="truncate font-medium">
            {tile.isLocal ? "我" : tile.email}
          </span>
          {tile.isLocal ? (
            <span className="shrink-0 rounded bg-white/15 px-1.5 py-0.5 text-[10px] text-white/80">
              本地
            </span>
          ) : null}
          {!tile.microphoneOn ? (
            <MicOff className="size-3.5 shrink-0 text-red-300" />
          ) : null}
          {!tile.cameraOn ? (
            <VideoOff className="size-3.5 shrink-0 text-white/70" />
          ) : null}
          <VolumeMeter
            stream={tile.stream}
            enabled={tile.microphoneOn}
            compact={compact}
            className="ml-auto"
          />
        </div>
        {!tile.isLocal && tile.muted ? (
          <div className="mt-1 text-[10px] text-amber-200">已静音</div>
        ) : null}
        {!tile.isLocal && tile.videoHidden ? (
          <div className="mt-1 text-[10px] text-amber-200">已屏蔽视频</div>
        ) : null}
      </div>

      {!tile.isLocal &&
      tile.connectionState &&
      !["connected", "complete"].includes(tile.connectionState) ? (
        <div className="absolute top-2 left-2 rounded bg-black/55 px-2 py-0.5 text-[10px] text-white/80 backdrop-blur">
          {tile.connectionState === "connecting"
            ? "连接中..."
            : tile.connectionState === "failed"
              ? "连接失败"
              : tile.connectionState === "disconnected"
                ? "连接中断"
                : tile.connectionState}
        </div>
      ) : null}

      <div className="absolute top-2 right-2 flex items-center gap-1.5">
        {!tile.isLocal ? (
          <>
            <TileActionButton
              label={tile.muted ? "取消静音" : "静音该成员"}
              active={tile.muted}
              onClick={onToggleMute}
            >
              {tile.muted ? (
                <VolumeX className="size-3.5" />
              ) : (
                <Volume2 className="size-3.5" />
              )}
            </TileActionButton>
            <TileActionButton
              label={tile.videoHidden ? "取消屏蔽视频" : "屏蔽该成员视频"}
              active={tile.videoHidden}
              onClick={onToggleVideoHidden}
            >
              {tile.videoHidden ? (
                <Eye className="size-3.5" />
              ) : (
                <EyeOff className="size-3.5" />
              )}
            </TileActionButton>
          </>
        ) : null}
        <TileActionButton
          label={spotlight ? "退出放大" : "放大画面"}
          active={spotlight}
          onClick={onSpotlight}
        >
          {spotlight ? (
            <Minimize2 className="size-3.5" />
          ) : (
            <Maximize2 className="size-3.5" />
          )}
        </TileActionButton>
      </div>
    </div>
  );
}

export function VideoGrid({
  tiles,
  aspectRatio,
  spotlightUserId,
  onSpotlight,
  onToggleMute,
  onToggleVideoHidden,
}: VideoGridProps) {
  if (tiles.length === 0) {
    return (
      <div
        className="flex w-full items-center justify-center rounded-xl border border-dashed bg-muted/20 text-sm text-muted-foreground"
        style={{ aspectRatio: videoAspectRatioCss(aspectRatio) }}
      >
        等待其他成员加入...
      </div>
    );
  }

  const spotlightTile = spotlightUserId
    ? tiles.find((tile) => tile.userId === spotlightUserId)
    : undefined;

  if (spotlightTile && tiles.length > 1) {
    const others = tiles.filter((tile) => tile.userId !== spotlightTile.userId);
    return (
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
        <div className="min-w-0 flex-1">
          <VideoTile
            tile={spotlightTile}
            aspectRatio={aspectRatio}
            spotlight
            onSpotlight={() => onSpotlight(null)}
            onToggleMute={() => onToggleMute(spotlightTile.userId)}
            onToggleVideoHidden={() =>
              onToggleVideoHidden(spotlightTile.userId)
            }
          />
        </div>
        <div className="flex gap-3 overflow-x-auto pb-1 lg:w-36 lg:flex-col lg:overflow-x-auto lg:overflow-y-auto lg:pb-0">
          {others.map((tile) => (
            <div key={tile.userId} className="w-32 shrink-0 lg:w-full">
              <VideoTile
                tile={tile}
                aspectRatio={aspectRatio}
                spotlight={false}
                compact
                onSpotlight={() => onSpotlight(tile.userId)}
                onToggleMute={() => onToggleMute(tile.userId)}
                onToggleVideoHidden={() => onToggleVideoHidden(tile.userId)}
              />
            </div>
          ))}
        </div>
      </div>
    );
  }

  const count = tiles.length;
  let gridClass = "grid gap-3";
  if (count === 1) {
    gridClass += " grid-cols-1";
  } else if (count === 2) {
    gridClass += " grid-cols-1 sm:grid-cols-2";
  } else if (count === 3) {
    gridClass += " grid-cols-1 sm:grid-cols-4";
  } else {
    gridClass += " grid-cols-1 sm:grid-cols-2";
  }

  return (
    <div className={gridClass}>
      {tiles.map((tile, index) => {
        let tileClass = "";
        if (count === 3) {
          tileClass =
            index < 2 ? "sm:col-span-2" : "sm:col-start-2 sm:col-span-2";
        }
        return (
          <div key={tile.userId} className={tileClass}>
            <VideoTile
              tile={tile}
              aspectRatio={aspectRatio}
              spotlight={false}
              onSpotlight={() =>
                onSpotlight(
                  spotlightUserId === tile.userId ? null : tile.userId,
                )
              }
              onToggleMute={() => onToggleMute(tile.userId)}
              onToggleVideoHidden={() => onToggleVideoHidden(tile.userId)}
            />
          </div>
        );
      })}
    </div>
  );
}
