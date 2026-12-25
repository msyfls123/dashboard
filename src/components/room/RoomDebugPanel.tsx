import { Check, Copy } from "lucide-react";
import { memo, useState, useSyncExternalStore } from "react";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import type {
  IceServerDebugInfo,
  RoomDebugInfo,
} from "@/components/room/useRoomMedia";
import type { RoomParticipant } from "@/lib/room/types";

interface RoomDebugPanelProps {
  subscribeDebugInfo: (listener: () => void) => () => void;
  getDebugInfo: () => RoomDebugInfo;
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

function formatTime(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return TIME_FORMATTER.format(date);
}

function formatBitrate(value: number | null): string {
  if (value == null) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)} Mbps`;
  return `${Math.round(value / 1000)} kbps`;
}

function formatBytes(value: number | null): string {
  if (value == null) return "—";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MB`;
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 font-mono text-xs break-all text-foreground">
        {value}
      </div>
    </div>
  );
}

function BooleanBadge({ value }: { value: boolean | null }) {
  if (value == null) return <span className="text-muted-foreground">—</span>;
  return (
    <span
      className={
        value
          ? "rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs text-amber-800"
          : "rounded-full border px-2 py-0.5 text-xs text-muted-foreground"
      }
    >
      {value ? "是" : "否"}
    </span>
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

export const RoomDebugPanel = memo(function RoomDebugPanel({
  subscribeDebugInfo,
  getDebugInfo,
  participants,
  socketStatus,
  mediaError,
  generalError,
}: RoomDebugPanelProps) {
  const debugInfo = useSyncExternalStore(
    subscribeDebugInfo,
    getDebugInfo,
    getDebugInfo,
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
            {formatTime(debugInfo.updatedAt)}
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
          <Field label="WebSocket 状态" value={socketStatus} />
          <Field label="本地媒体错误" value={mediaError ?? "无"} />
          <Field label="最近错误提示" value={generalError ?? "无"} />
          <Field
            label="ICE Transport Policy"
            value={debugInfo.iceTransportPolicy}
          />
          <Field
            label="ICE Servers 更新时间"
            value={formatTime(debugInfo.iceServersUpdatedAt)}
          />
          <Field
            label="PeerConnection 数量"
            value={String(debugInfo.peers.length)}
          />
        </div>

        <IceServersAccordion servers={debugInfo.iceServers} />
      </div>

      <div className="rounded-lg border bg-muted/20 p-4">
        <h3 className="text-sm font-semibold">
          RTCPeerConnection 状态（{debugInfo.peers.length}）
        </h3>
        {debugInfo.peers.length === 0 ? (
          <p className="mt-3 text-xs text-muted-foreground">
            当前没有 PeerConnection
          </p>
        ) : (
          <div className="mt-3 space-y-3">
            {debugInfo.peers.map((peer) => (
              <div
                key={peer.peerId}
                className="rounded-md border bg-background p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm font-medium">
                    {emailByUserId.get(peer.peerId) ?? "未知成员"}
                  </div>
                  <div className="font-mono text-xs text-muted-foreground">
                    {peer.peerId}
                  </div>
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <Field label="connectionState" value={peer.connectionState} />
                  <Field
                    label="iceConnectionState"
                    value={peer.iceConnectionState}
                  />
                  <Field
                    label="iceGatheringState"
                    value={peer.iceGatheringState}
                  />
                  <Field label="signalingState" value={peer.signalingState} />
                  <Field
                    label="localDescription"
                    value={peer.localDescription ?? "null"}
                  />
                  <Field
                    label="remoteDescription"
                    value={peer.remoteDescription ?? "null"}
                  />
                  <Field
                    label="待处理 ICE candidate"
                    value={String(peer.pendingCandidates)}
                  />
                  <Field
                    label="selectedPair.state"
                    value={peer.selectedPairState ?? "—"}
                  />
                  <Field
                    label="localCandidateType"
                    value={peer.localCandidateType ?? "—"}
                  />
                  <Field
                    label="remoteCandidateType"
                    value={peer.remoteCandidateType ?? "—"}
                  />
                  <Field
                    label="localAddress"
                    value={peer.localAddress ?? "—"}
                  />
                  <Field
                    label="remoteAddress"
                    value={peer.remoteAddress ?? "—"}
                  />
                  <Field
                    label="bytesSent"
                    value={
                      peer.bytesSent == null
                        ? "—"
                        : `${formatBytes(peer.bytesSent)} (${peer.bytesSent} B)`
                    }
                  />
                  <Field
                    label="bytesReceived"
                    value={
                      peer.bytesReceived == null
                        ? "—"
                        : `${formatBytes(peer.bytesReceived)} (${peer.bytesReceived} B)`
                    }
                  />
                  <Field
                    label="可用发送带宽"
                    value={formatBitrate(peer.availableOutgoingBitrate)}
                  />
                  <Field
                    label="Stats 更新时间"
                    value={formatTime(peer.lastStatsAt)}
                  />
                  <div>
                    <div className="text-xs text-muted-foreground">
                      是否走 TURN relay
                    </div>
                    <div className="mt-1">
                      <BooleanBadge value={peer.relay} />
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">
                      带宽受限
                    </div>
                    <div className="mt-1">
                      <BooleanBadge value={peer.bandwidthLimited} />
                    </div>
                  </div>
                </div>
              </div>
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
