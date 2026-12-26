import { Check, Copy } from "lucide-react";
import { memo, useState, useSyncExternalStore } from "react";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import {
  roomDebugStore,
  type IceServerDebugInfo,
  type PeerDebugInfo,
  type PeerDebugTone,
} from "@/lib/room/debug-store";
import type { RoomParticipant } from "@/lib/room/types";

interface RoomDebugPanelProps {
  participants: RoomParticipant[];
  socketStatus: string;
  mediaError: string | null;
  generalError: string | null;
}

const TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  hour12: false,
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

function formatClock(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return TIME_FORMATTER.format(date);
}

function formatBitrate(value: number | null): string {
  if (value == null) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)} Mbps`;
  if (value >= 1000) return `${Math.round(value / 1000)} kbps`;
  return `${Math.round(value)} bps`;
}

function formatRtt(value: number | null): string {
  if (value == null) return "—";
  return `${Math.round(value)} ms`;
}

function formatFps(value: number | null): string {
  if (value == null) return "—";
  return String(Math.round(value));
}

function formatPacketLoss(value: number | null): string {
  if (value == null) return "—";
  if (value === 0) return "0%";
  return `${value.toFixed(1)}%`;
}

function formatCandidateType(
  type: string | null,
  protocol: string | null,
): string {
  if (!type && !protocol) return "—";
  const candidateType = type ?? "—";
  const candidateProtocol = protocol ? protocol.toUpperCase() : "—";
  return `${candidateType} / ${candidateProtocol}`;
}

function formatCandidateAddress(
  peer: PeerDebugInfo,
  side: "local" | "remote",
): string {
  const pair = peer.selectedPair;
  if (!pair) return "—";
  const address = side === "local" ? pair.localAddress : pair.remoteAddress;
  if (address) return address;
  const type =
    side === "local" ? pair.localCandidateType : pair.remoteCandidateType;
  if (type === "relay") return "TURN 中继";
  if (type === "srflx" || type === "prflx") return "公网映射";
  if (type === "host") return "局域网";
  return "—";
}

function formatIceState(state: string): string {
  switch (state) {
    case "connected":
    case "completed":
      return "Connected";
    case "checking":
      return "Checking";
    case "disconnected":
      return "Disconnected";
    case "failed":
      return "Failed";
    case "closed":
      return "Closed";
    case "new":
      return "New";
    default:
      return state;
  }
}

function connectionTypeLabel(peer: PeerDebugInfo): string {
  if (!peer.selectedPair) return "—";
  return peer.relay ? "TURN Relay" : "Direct P2P";
}

function connectionBadge(peer: PeerDebugInfo): {
  label: string;
  className: string;
} {
  switch (peer.connectionState) {
    case "connected":
      return {
        label: "Connected",
        className:
          "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300",
      };
    case "connecting":
      return {
        label: "Connecting",
        className:
          "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300",
      };
    case "disconnected":
      return {
        label: "Disconnected",
        className:
          "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300",
      };
    case "failed":
      return {
        label: "Failed",
        className:
          "border-destructive/30 bg-destructive/10 text-destructive dark:border-destructive/50",
      };
    default:
      return {
        label: peer.connectionState,
        className:
          "border-border bg-muted text-muted-foreground dark:bg-muted/50",
      };
  }
}

const TONE_TEXT_CLASS: Record<PeerDebugTone, string> = {
  neutral: "text-foreground",
  success: "text-emerald-600 dark:text-emerald-400",
  warning: "text-amber-600 dark:text-amber-400",
  error: "text-destructive",
};

const TONE_DOT_CLASS: Record<PeerDebugTone, string> = {
  neutral: "border-muted-foreground/60",
  success: "border-emerald-500",
  warning: "border-amber-500",
  error: "border-destructive",
};

function Metric({
  label,
  value,
  large = false,
}: {
  label: string;
  value: string;
  large?: boolean;
}) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div
        className={
          large
            ? "mt-1 text-lg font-semibold text-foreground"
            : "mt-1 text-sm font-semibold text-foreground"
        }
      >
        {value}
      </div>
    </div>
  );
}

function TransferRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-4 py-0.5 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-mono font-semibold text-foreground">{value}</span>
    </div>
  );
}

const IceServersAccordion = memo(function IceServersAccordion({
  servers,
}: {
  servers: IceServerDebugInfo[];
}) {
  if (servers.length === 0) {
    return <p className="mt-3 text-xs text-muted-foreground">暂无 ICE Servers</p>;
  }
  return (
    <Accordion className="mt-3 rounded-lg border bg-background px-3">
      <AccordionItem value="ice-servers" className="border-b-0">
        <AccordionTrigger className="py-2.5 text-xs hover:no-underline">
          <span className="flex flex-wrap items-center gap-2">
            <span>ICE Servers 配置</span>
            <span className="font-normal text-muted-foreground">
              （{servers.length}）
            </span>
          </span>
        </AccordionTrigger>
        <AccordionContent className="pt-0 pb-3">
          <ul className="space-y-2">
            {servers.map((server, index) => (
              <li
                key={`${server.urls.join(",")}-${index}`}
                className="rounded-md border bg-muted/30 px-3 py-2 text-xs"
              >
                <div className="font-mono break-all">
                  {server.urls.map((url, urlIndex) => (
                    <div key={`${url}-${urlIndex}`}>{url}</div>
                  ))}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-3 text-muted-foreground">
                  <span>username: {server.username ?? "—"}</span>
                  <span>
                    credential: {server.hasCredential ? "已配置" : "无"}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
});

const PeerDebugCard = memo(function PeerDebugCard({
  peer,
  email,
}: {
  peer: PeerDebugInfo;
  email?: string;
}) {
  const badge = connectionBadge(peer);
  const pair = peer.selectedPair;
  return (
    <article className="rounded-xl border bg-background p-4 shadow-xs sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-base font-semibold">
            Peer: {email ?? peer.peerId}
          </h3>
          {email ? (
            <div className="mt-0.5 font-mono text-xs text-muted-foreground">
              {peer.peerId}
            </div>
          ) : null}
        </div>
        <span
          className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-medium ${badge.className}`}
        >
          {badge.label}
        </span>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-x-6 gap-y-4">
        <Metric label="ICE State" value={formatIceState(peer.iceConnectionState)} />
        <Metric label="Connection Type" value={connectionTypeLabel(peer)} />
        <Metric label="RTT" value={formatRtt(peer.rttMs)} large />
        <Metric label="Video FPS" value={formatFps(peer.videoFps)} large />
      </div>

      <div className="my-4 h-px bg-border" />

      <div>
        <h4 className="text-sm font-semibold">ICE Candidate Pair</h4>
        <div className="mt-3 grid grid-cols-2 gap-4 text-xs font-semibold text-muted-foreground">
          <div>Local</div>
          <div>Remote</div>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-4 border-t pt-2 text-sm">
          <div>
            {formatCandidateType(
              pair?.localCandidateType ?? null,
              pair?.localProtocol ?? null,
            )}
          </div>
          <div>
            {formatCandidateType(
              pair?.remoteCandidateType ?? null,
              pair?.remoteProtocol ?? null,
            )}
          </div>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-4 border-t pt-2 font-mono text-xs">
          <div className="break-all">{formatCandidateAddress(peer, "local")}</div>
          <div className="break-all">
            {formatCandidateAddress(peer, "remote")}
          </div>
        </div>
      </div>

      <div className="my-4 h-px bg-border" />

      <div>
        <h4 className="text-sm font-semibold">实时传输</h4>
        <div className="mt-2 space-y-1">
          <TransferRow label="发送带宽" value={formatBitrate(peer.sendBitrate)} />
          <TransferRow
            label="接收带宽"
            value={formatBitrate(peer.receiveBitrate)}
          />
          <TransferRow
            label="丢包率"
            value={formatPacketLoss(peer.packetLossPercent)}
          />
        </div>
      </div>

      <div className="my-4 h-px bg-border" />

      <div>
        <h4 className="text-sm font-semibold">连接事件</h4>
        {peer.events.length === 0 ? (
          <p className="mt-2 text-xs text-muted-foreground">暂无连接事件</p>
        ) : (
          <ol className="mt-3 space-y-2">
            {peer.events.map((event, index) => {
              const isLast = index === peer.events.length - 1;
              return (
                <li key={event.id} className="relative flex gap-3 pl-5">
                  <span
                    className={`absolute top-1.5 left-0.75 size-2.5 rounded-full border-2 bg-background ${TONE_DOT_CLASS[event.tone]}`}
                  />
                  {!isLast ? (
                    <span className="absolute top-4 -bottom-2 left-1.75 w-px bg-border" />
                  ) : null}
                  <div className="min-w-0">
                    <div className="text-xs text-muted-foreground">
                      {formatClock(event.at)}
                    </div>
                    <div
                      className={`mt-0.5 text-sm font-medium ${TONE_TEXT_CLASS[event.tone]}`}
                    >
                      {event.label}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>

      <p className="mt-4 text-xs text-muted-foreground">
        以上为实时连接数据，每 5 秒在浏览器空闲时更新
        {peer.bandwidthLimited ? " · 当前带宽受限" : ""}。
      </p>
    </article>
  );
});

export const RoomDebugPanel = memo(function RoomDebugPanel({
  participants,
  socketStatus,
  mediaError,
  generalError,
}: RoomDebugPanelProps) {
  const debugInfo = useSyncExternalStore(
    roomDebugStore.subscribe,
    roomDebugStore.getSnapshot,
    roomDebugStore.getSnapshot,
  );
  const [copied, setCopied] = useState(false);
  const emailByUserId = new Map(
    participants.map((participant) => [participant.userId, participant.email]),
  );

  const handleCopy = async () => {
    const snapshot = JSON.stringify(
      {
        websocket: socketStatus,
        mediaError,
        generalError,
        ...debugInfo,
      },
      null,
      2,
    );
    try {
      await navigator.clipboard.writeText(snapshot);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      window.prompt("复制调试信息", snapshot);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">调试信息</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            当前 RTCPeerConnection 配置、连接状态与错误信息；更新于{" "}
            {formatClock(debugInfo.updatedAt)}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void handleCopy()}
        >
          {copied ? <Check /> : <Copy />}
          {copied ? "已复制" : "复制调试信息"}
        </Button>
      </div>

      <div className="rounded-lg border bg-muted/20 p-4">
        <h3 className="text-sm font-semibold">连接概况</h3>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Metric label="WebSocket 状态" value={socketStatus} />
          <Metric label="PeerConnection 数量" value={String(debugInfo.peers.length)} />
          <Metric
            label="ICE Transport Policy"
            value="all"
          />
          <Metric label="本地媒体错误" value={mediaError ?? "无"} />
          <Metric label="最近错误提示" value={generalError ?? "无"} />
          <Metric
            label="ICE Servers 更新时间"
            value={formatClock(debugInfo.iceServersUpdatedAt)}
          />
        </div>
        <IceServersAccordion servers={debugInfo.iceServers} />
      </div>

      <div>
        <h3 className="text-sm font-semibold">
          RTCPeerConnection 状态（{debugInfo.peers.length}）
        </h3>
        {debugInfo.peers.length === 0 ? (
          <p className="mt-3 rounded-lg border bg-muted/20 px-4 py-5 text-xs text-muted-foreground">
            当前没有 PeerConnection
          </p>
        ) : (
          <div className="mt-3 grid gap-4 xl:grid-cols-2">
            {debugInfo.peers.map((peer) => (
              <PeerDebugCard
                key={peer.peerId}
                peer={peer}
                email={emailByUserId.get(peer.peerId)}
              />
            ))}
          </div>
        )}
      </div>

      <div className="rounded-lg border bg-muted/20 p-4">
        <h3 className="text-sm font-semibold">
          连接错误（{debugInfo.errors.length}）
        </h3>
        {debugInfo.errors.length === 0 ? (
          <p className="mt-3 text-xs text-muted-foreground">暂无连接错误</p>
        ) : (
          <ul className="mt-3 max-h-64 space-y-2 overflow-y-auto pr-1">
            {debugInfo.errors.map((error, index) => (
              <li
                key={`${error}-${index}`}
                className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 font-mono text-xs break-all text-destructive"
              >
                {error}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
});
