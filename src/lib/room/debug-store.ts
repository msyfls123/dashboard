export type PeerDebugTone = "neutral" | "success" | "warning" | "error";

export interface IceServerDebugInfo {
  urls: string[];
  username?: string;
  hasCredential: boolean;
}

export interface CandidatePairDebugInfo {
  state: string | null;
  localCandidateType: string | null;
  remoteCandidateType: string | null;
  localProtocol: string | null;
  remoteProtocol: string | null;
  localAddress: string | null;
  remoteAddress: string | null;
  localPort: number | null;
  remotePort: number | null;
  bytesSent: number | null;
  bytesReceived: number | null;
  availableOutgoingBitrate: number | null;
  currentRoundTripTime: number | null;
}

export interface PeerConnectionStateInfo {
  connectionState: string;
  iceConnectionState: string;
  iceGatheringState: string;
  signalingState: string;
  pendingCandidates: number;
}

export interface PeerDebugEvent {
  id: number;
  at: string;
  label: string;
  tone: PeerDebugTone;
}

export interface PeerStatsUpdate {
  selectedPair: CandidatePairDebugInfo | null;
  relay: boolean | null;
  rttMs: number | null;
  videoFps: number | null;
  sendBitrate: number | null;
  receiveBitrate: number | null;
  packetLossPercent: number | null;
  availableOutgoingBitrate: number | null;
  bandwidthLimited: boolean | null;
  bytesSent: number | null;
  bytesReceived: number | null;
  videoReceiving?: boolean;
  lastStatsAt: string;
}

export interface PeerDebugInfo extends PeerConnectionStateInfo {
  peerId: string;
  selectedPair: CandidatePairDebugInfo | null;
  relay: boolean | null;
  rttMs: number | null;
  videoFps: number | null;
  sendBitrate: number | null;
  receiveBitrate: number | null;
  packetLossPercent: number | null;
  availableOutgoingBitrate: number | null;
  bandwidthLimited: boolean | null;
  bytesSent: number | null;
  bytesReceived: number | null;
  lastStatsAt: string | null;
  events: PeerDebugEvent[];
}

export interface RoomDebugInfo {
  updatedAt: string | null;
  iceServers: IceServerDebugInfo[];
  iceServersUpdatedAt: string | null;
  peers: PeerDebugInfo[];
  errors: string[];
}

const MAX_EVENTS_PER_PEER = 40;
const MAX_ERRORS = 30;
const ERROR_DEDUPE_MS = 1500;
const CLOCK_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  hour12: false,
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

export function summarizeIceServers(
  servers: RTCIceServer[],
): IceServerDebugInfo[] {
  return servers.map((server) => ({
    urls: Array.isArray(server.urls) ? server.urls : [server.urls],
    username: server.username,
    hasCredential: Boolean(server.credential),
  }));
}

function createInitialSnapshot(): RoomDebugInfo {
  return {
    updatedAt: null,
    iceServers: [],
    iceServersUpdatedAt: null,
    peers: [],
    errors: [],
  };
}

function createPeer(peerId: string, state?: Partial<PeerConnectionStateInfo>): PeerDebugInfo {
  return {
    peerId,
    connectionState: state?.connectionState ?? "new",
    iceConnectionState: state?.iceConnectionState ?? "new",
    iceGatheringState: state?.iceGatheringState ?? "new",
    signalingState: state?.signalingState ?? "stable",
    pendingCandidates: state?.pendingCandidates ?? 0,
    selectedPair: null,
    relay: null,
    rttMs: null,
    videoFps: null,
    sendBitrate: null,
    receiveBitrate: null,
    packetLossPercent: null,
    availableOutgoingBitrate: null,
    bandwidthLimited: null,
    bytesSent: null,
    bytesReceived: null,
    lastStatsAt: null,
    events: [],
  };
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

class RoomDebugStore {
  private snapshot: RoomDebugInfo = createInitialSnapshot();
  private listeners = new Set<() => void>();
  private nextEventId = 0;
  private lastError: { key: string; at: number } | null = null;

  readonly getSnapshot = (): RoomDebugInfo => this.snapshot;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit(next: RoomDebugInfo): void {
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }

  reset(iceServers: RTCIceServer[] = []): void {
    this.nextEventId = 0;
    this.lastError = null;
    this.emit({
      ...createInitialSnapshot(),
      updatedAt: new Date().toISOString(),
      iceServers: summarizeIceServers(iceServers),
    });
  }

  setIceServers(servers: RTCIceServer[]): void {
    const summary = summarizeIceServers(servers);
    if (JSON.stringify(summary) === JSON.stringify(this.snapshot.iceServers)) {
      return;
    }
    const now = new Date().toISOString();
    this.emit({
      ...this.snapshot,
      iceServers: summary,
      iceServersUpdatedAt: now,
      updatedAt: now,
    });
  }

  ensurePeer(
    peerId: string,
    state?: Partial<PeerConnectionStateInfo>,
  ): void {
    if (this.snapshot.peers.some((peer) => peer.peerId === peerId)) return;
    this.emit({
      ...this.snapshot,
      peers: [...this.snapshot.peers, createPeer(peerId, state)],
      updatedAt: new Date().toISOString(),
    });
  }

  syncPeerState(
    peerId: string,
    state: Partial<PeerConnectionStateInfo>,
    event?: { label: string; tone?: PeerDebugTone },
  ): void {
    const index = this.snapshot.peers.findIndex((peer) => peer.peerId === peerId);
    if (index < 0) return;
    const current = this.snapshot.peers[index];
    let changed = false;
    const next: PeerDebugInfo = { ...current };
    for (const key of [
      "connectionState",
      "iceConnectionState",
      "iceGatheringState",
      "signalingState",
      "pendingCandidates",
    ] as const) {
      const value = state[key];
      if (value !== undefined && current[key] !== value) {
        (next as unknown as Record<string, unknown>)[key] = value;
        changed = true;
      }
    }

    if (event) {
      const last = current.events[current.events.length - 1];
      if (last?.label !== event.label) {
        const nextEvent: PeerDebugEvent = {
          id: ++this.nextEventId,
          at: new Date().toISOString(),
          label: event.label,
          tone: event.tone ?? "neutral",
        };
        next.events = [...current.events, nextEvent].slice(-MAX_EVENTS_PER_PEER);
        changed = true;
      }
    }

    if (!changed) return;
    const peers = [...this.snapshot.peers];
    peers[index] = next;
    this.emit({
      ...this.snapshot,
      peers,
      updatedAt: new Date().toISOString(),
    });
  }

  setPeerStats(peerId: string, stats: PeerStatsUpdate): void {
    const index = this.snapshot.peers.findIndex((peer) => peer.peerId === peerId);
    if (index < 0) return;
    const current = this.snapshot.peers[index];
    let events = current.events;
    if (
      stats.videoReceiving &&
      !events.some((event) => event.label === "Video Receiving")
    ) {
      const nextEvent: PeerDebugEvent = {
        id: ++this.nextEventId,
        at: stats.lastStatsAt,
        label: "Video Receiving",
        tone: "success",
      };
      events = [...events, nextEvent].slice(-MAX_EVENTS_PER_PEER);
    }
    const next: PeerDebugInfo = {
      ...current,
      selectedPair: stats.selectedPair,
      relay: stats.relay,
      rttMs: stats.rttMs,
      videoFps: stats.videoFps,
      sendBitrate: stats.sendBitrate,
      receiveBitrate: stats.receiveBitrate,
      packetLossPercent: stats.packetLossPercent,
      availableOutgoingBitrate: stats.availableOutgoingBitrate,
      bandwidthLimited: stats.bandwidthLimited,
      bytesSent: stats.bytesSent,
      bytesReceived: stats.bytesReceived,
      lastStatsAt: stats.lastStatsAt,
      events,
    };
    const peers = [...this.snapshot.peers];
    peers[index] = next;
    this.emit({
      ...this.snapshot,
      peers,
      updatedAt: new Date().toISOString(),
    });
  }

  removePeer(peerId: string): void {
    const peers = this.snapshot.peers.filter((peer) => peer.peerId !== peerId);
    if (peers.length === this.snapshot.peers.length) return;
    this.emit({
      ...this.snapshot,
      peers,
      updatedAt: new Date().toISOString(),
    });
  }

  addError(source: string, error: unknown): void {
    const message = errorMessage(error);
    const key = `${source}: ${message}`;
    const now = Date.now();
    if (
      this.lastError &&
      this.lastError.key === key &&
      now - this.lastError.at < ERROR_DEDUPE_MS
    ) {
      return;
    }
    this.lastError = { key, at: now };
    const stamp = CLOCK_FORMATTER.format(new Date(now));
    const errors = [`[${stamp}] ${source}: ${message}`, ...this.snapshot.errors].slice(
      0,
      MAX_ERRORS,
    );
    this.emit({
      ...this.snapshot,
      errors,
      updatedAt: new Date().toISOString(),
    });
  }
}

export const roomDebugStore = new RoomDebugStore();
