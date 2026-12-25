import { useCallback, useEffect, useRef, useState } from "react";

import {
  acquireLocalMedia,
  analyzePeerStats,
  applyLocalVideoConstraints,
  applyVideoSenderBitrate,
  DEFAULT_ICE_SERVERS,
  fetchIceServers,
  type VideoResolutionKey,
} from "@/lib/room/media";
import type { QualityPolicy } from "@/lib/room/types";

const STATS_POLL_INTERVAL_MS = 3000;
const ADAPTIVE_DOWN_BANDWIDTH = 900_000;
const ADAPTIVE_UP_BANDWIDTH = 1_200_000;
const FALLBACK_STUN: RTCIceServer[] = DEFAULT_ICE_SERVERS;
const DEBUG_TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  hour12: false,
});
const AUDIO_LEVEL_QUANTIZE = 50;
const DEBUG_ERROR_DEDUPE_MS = 1500;

type AudioLevelListener = (level: number) => void;

class AudioLevelStore {
  private levels = new Map<string, number>();
  private listeners = new Map<string, Set<AudioLevelListener>>();

  get(userId: string): number {
    return this.levels.get(userId) ?? 0;
  }

  set(userId: string, rawLevel: number): void {
    const level = Math.min(
      1,
      Math.max(
        0,
        Math.round(rawLevel * AUDIO_LEVEL_QUANTIZE) / AUDIO_LEVEL_QUANTIZE,
      ),
    );
    if ((this.levels.get(userId) ?? 0) === level) return;
    this.levels.set(userId, level);
    const listeners = this.listeners.get(userId);
    if (!listeners) return;
    for (const listener of listeners) listener(level);
  }

  subscribe(userId: string, listener: AudioLevelListener): () => void {
    let listeners = this.listeners.get(userId);
    if (!listeners) {
      listeners = new Set();
      this.listeners.set(userId, listeners);
    }
    listeners.add(listener);
    listener(this.get(userId));
    return () => {
      listeners?.delete(listener);
      if (listeners && listeners.size === 0) {
        this.listeners.delete(userId);
      }
    };
  }

  clear(): void {
    for (const userId of Array.from(this.levels.keys())) {
      this.set(userId, 0);
    }
  }
}

type DebugInfoListener = () => void;

class DebugInfoStore {
  private snapshot: RoomDebugInfo;
  private listeners = new Set<DebugInfoListener>();

  constructor(initial: RoomDebugInfo) {
    this.snapshot = initial;
  }

  readonly getSnapshot = (): RoomDebugInfo => this.snapshot;

  readonly subscribe = (listener: DebugInfoListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  set(next: RoomDebugInfo): void {
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }
}

function createInitialDebugInfo(): RoomDebugInfo {
  return {
    iceServers: summarizeIceServers(FALLBACK_STUN),
    iceServersUpdatedAt: null,
    iceTransportPolicy: "all",
    peers: [],
    errors: [],
    updatedAt: new Date().toISOString(),
  };
}

const EMPTY_DEBUG_INFO: RoomDebugInfo = createInitialDebugInfo();

interface AudioMonitor {
  streamId: string;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  silentGain: GainNode;
  data: Uint8Array<ArrayBuffer>;
}

interface PeerEntry {
  pc: RTCPeerConnection;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  suppressNegotiation: boolean;
  pendingCandidates: RTCIceCandidateInit[];
  remoteStream: MediaStream;
  closed: boolean;
  iceRestartTimer: number | null;
  iceRestartAttempts: number;
}

interface StartPeerOptions {
  initiator: boolean;
  suppressNegotiation?: boolean;
}

export interface RemoteMediaState {
  camera: boolean;
  microphone: boolean;
}

export interface IceServerDebugInfo {
  urls: string[];
  username?: string;
  hasCredential: boolean;
}

export interface PeerDebugInfo {
  peerId: string;
  connectionState: string;
  iceConnectionState: string;
  iceGatheringState: string;
  signalingState: string;
  localDescription: string | null;
  remoteDescription: string | null;
  pendingCandidates: number;
  relay: boolean | null;
  bandwidthLimited: boolean | null;
  availableOutgoingBitrate: number | null;
  selectedPairState: string | null;
  localCandidateType: string | null;
  remoteCandidateType: string | null;
  localAddress: string | null;
  remoteAddress: string | null;
  bytesSent: number | null;
  bytesReceived: number | null;
  lastStatsAt: string | null;
}

export interface RoomDebugInfo {
  iceServers: IceServerDebugInfo[];
  iceServersUpdatedAt: string | null;
  iceTransportPolicy: "all";
  peers: PeerDebugInfo[];
  errors: string[];
  updatedAt: string;
}

interface PeerDebugStats {
  relay: boolean;
  bandwidthLimited: boolean;
  availableOutgoingBitrate: number | null;
  selectedPairState: string | null;
  localCandidateType: string | null;
  remoteCandidateType: string | null;
  localAddress: string | null;
  remoteAddress: string | null;
  bytesSent: number | null;
  bytesReceived: number | null;
  updatedAt: string;
}

function summarizeIceServers(servers: RTCIceServer[]): IceServerDebugInfo[] {
  return servers.map((server) => ({
    urls: Array.isArray(server.urls) ? server.urls : [server.urls],
    username: server.username,
    hasCredential: Boolean(server.credential),
  }));
}

export interface RoomMediaApi {
  localStream: MediaStream | null;
  localCameraOn: boolean;
  localMicOn: boolean;
  mediaLoading: boolean;
  mediaError: string | null;
  remoteStreams: Record<string, MediaStream>;
  peerStates: Record<string, string>;
  remoteMedia: Record<string, RemoteMediaState>;
  subscribeDebugInfo: (listener: () => void) => () => void;
  getDebugInfo: () => RoomDebugInfo;
  subscribeAudioLevel: (
    userId: string,
    listener: (level: number) => void,
  ) => () => void;
  toggleCamera: () => void;
  toggleMic: () => void;
  retryLocalMedia: () => void;
  handleRoomState: (onlineUserIds: string[]) => void;
  handleParticipantJoined: (userId: string) => void;
  handleParticipantLeft: (userId: string) => void;
  handleSignal: (from: string, data: unknown) => void;
  handleMediaState: (
    from: string,
    camera: boolean,
    microphone: boolean,
  ) => void;
}

interface UseRoomMediaOptions {
  selfUserId: string | null;
  active: boolean;
  debugActive?: boolean;
  audioLevelsEnabled?: boolean;
  qualityPolicy: QualityPolicy | null;
  sendPacket: (payload: Record<string, unknown>, silent?: boolean) => boolean;
}

function attachmentKind(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const kind = (data as { kind?: unknown }).kind;
  return typeof kind === "string" ? kind : null;
}

export function useRoomMedia({
  selfUserId,
  active,
  debugActive = false,
  audioLevelsEnabled = true,
  qualityPolicy,
  sendPacket,
}: UseRoomMediaOptions): RoomMediaApi {
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [localCameraOn, setLocalCameraOn] = useState(false);
  const [localMicOn, setLocalMicOn] = useState(false);
  const [mediaLoading, setMediaLoading] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [remoteStreams, setRemoteStreams] = useState<
    Record<string, MediaStream>
  >({});
  const [peerStates, setPeerStates] = useState<Record<string, string>>({});
  const [remoteMedia, setRemoteMedia] = useState<
    Record<string, RemoteMediaState>
  >({});
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioMonitorsRef = useRef<Map<string, AudioMonitor>>(new Map());
  const audioLevelStoreRef = useRef<AudioLevelStore | null>(null);
  if (!audioLevelStoreRef.current) {
    audioLevelStoreRef.current = new AudioLevelStore();
  }
  const debugStoreRef = useRef<DebugInfoStore | null>(null);
  if (!debugStoreRef.current) {
    debugStoreRef.current = new DebugInfoStore(createInitialDebugInfo());
  }
  const lastDebugSignatureRef = useRef<string | null>(null);
  const iceServersDebugRef = useRef<{
    source: RTCIceServer[] | null;
    summary: IceServerDebugInfo[];
  }>({ source: null, summary: summarizeIceServers(FALLBACK_STUN) });
  const lastDebugErrorRef = useRef<{ key: string; at: number } | null>(null);

  const localStreamRef = useRef<MediaStream | null>(null);
  const localCameraOnRef = useRef(false);
  const localMicOnRef = useRef(false);
  const activeRef = useRef(active);
  const debugActiveRef = useRef(debugActive);
  const selfUserIdRef = useRef(selfUserId);
  const sendPacketRef = useRef(sendPacket);
  const qualityPolicyRef = useRef<QualityPolicy | null>(qualityPolicy);

  const peersRef = useRef<Map<string, PeerEntry>>(new Map());
  const peerPromisesRef = useRef<Map<string, Promise<PeerEntry | null>>>(
    new Map(),
  );
  const peerGenerationsRef = useRef<Map<string, number>>(new Map());
  const pendingCandidatesRef = useRef<
    Map<string, RTCIceCandidateInit[]>
  >(new Map());

  const iceServersRef = useRef<RTCIceServer[]>(FALLBACK_STUN);
  const iceServersExpiryRef = useRef(0);
  const iceServersPromiseRef = useRef<Promise<RTCIceServer[]> | null>(null);
  const iceServersUpdatedRef = useRef<string | null>(null);
  const peerDebugStatsRef = useRef<Map<string, PeerDebugStats>>(new Map());
  const debugErrorsRef = useRef<string[]>([]);

  const appliedResolutionRef = useRef<VideoResolutionKey | null>(null);
  const adaptiveDownRef = useRef(false);
  const badStatsCountRef = useRef(0);
  const goodStatsCountRef = useRef(0);
  const lastRelayRef = useRef<boolean | null>(null);
  const pollStatsRef = useRef<() => void>(() => {});

  const buildDebugSnapshot = useCallback((): Omit<
    RoomDebugInfo,
    "updatedAt"
  > => {
    const peers: PeerDebugInfo[] = Array.from(peersRef.current.entries())
      .map(([peerId, entry]) => {
        const stats = peerDebugStatsRef.current.get(peerId);
        const pc = entry.pc;
        return {
          peerId,
          connectionState: pc.connectionState,
          iceConnectionState: pc.iceConnectionState,
          iceGatheringState: pc.iceGatheringState,
          signalingState: pc.signalingState,
          localDescription: pc.localDescription?.type ?? null,
          remoteDescription: pc.remoteDescription?.type ?? null,
          pendingCandidates: entry.pendingCandidates.length,
          relay: stats?.relay ?? null,
          bandwidthLimited: stats?.bandwidthLimited ?? null,
          availableOutgoingBitrate: stats?.availableOutgoingBitrate ?? null,
          selectedPairState: stats?.selectedPairState ?? null,
          localCandidateType: stats?.localCandidateType ?? null,
          remoteCandidateType: stats?.remoteCandidateType ?? null,
          localAddress: stats?.localAddress ?? null,
          remoteAddress: stats?.remoteAddress ?? null,
          bytesSent: stats?.bytesSent ?? null,
          bytesReceived: stats?.bytesReceived ?? null,
          lastStatsAt: stats?.updatedAt ?? null,
        } satisfies PeerDebugInfo;
      })
      .sort((left, right) => left.peerId.localeCompare(right.peerId));

    if (iceServersDebugRef.current.source !== iceServersRef.current) {
      iceServersDebugRef.current = {
        source: iceServersRef.current,
        summary: summarizeIceServers(iceServersRef.current),
      };
    }

    return {
      iceServers: iceServersDebugRef.current.summary,
      iceServersUpdatedAt: iceServersUpdatedRef.current,
      iceTransportPolicy: "all",
      peers,
      errors: [...debugErrorsRef.current],
    };
  }, []);

  const refreshDebugInfo = useCallback(() => {
    if (!debugActiveRef.current) return;
    const snapshot = buildDebugSnapshot();
    const signature = JSON.stringify(snapshot);
    if (signature === lastDebugSignatureRef.current) return;
    lastDebugSignatureRef.current = signature;
    debugStoreRef.current?.set({
      ...snapshot,
      updatedAt: new Date().toISOString(),
    });
  }, [buildDebugSnapshot]);

  const subscribeDebugInfo = useCallback((listener: () => void) => {
    const store = debugStoreRef.current;
    if (!store) return () => {};
    return store.subscribe(listener);
  }, []);

  const getDebugInfo = useCallback((): RoomDebugInfo => {
    return debugStoreRef.current?.getSnapshot() ?? EMPTY_DEBUG_INFO;
  }, []);

  const logDebugError = useCallback(
    (source: string, error: unknown) => {
      const message =
        error instanceof Error
          ? error.message
          : typeof error === "string"
            ? error
            : (() => {
                try {
                  return JSON.stringify(error);
                } catch {
                  return String(error);
                }
              })();
      const key = `${source}: ${message}`;
      const now = Date.now();
      const previous = lastDebugErrorRef.current;
      if (previous && previous.key === key && now - previous.at < DEBUG_ERROR_DEDUPE_MS) {
        return;
      }
      lastDebugErrorRef.current = { key, at: now };
      const timestamp = DEBUG_TIME_FORMATTER.format(new Date());
      debugErrorsRef.current = [
        `[${timestamp}] ${source}: ${message}`,
        ...debugErrorsRef.current,
      ].slice(0, 20);
      refreshDebugInfo();
    },
    [refreshDebugInfo],
  );

  useEffect(() => {
    activeRef.current = active;
  }, [active]);
  useEffect(() => {
    debugActiveRef.current = debugActive;
    if (debugActive) refreshDebugInfo();
  }, [debugActive, refreshDebugInfo]);
  useEffect(() => {
    selfUserIdRef.current = selfUserId;
  }, [selfUserId]);
  useEffect(() => {
    sendPacketRef.current = sendPacket;
  }, [sendPacket]);

  const getDesiredResolution = useCallback((): VideoResolutionKey => {
    const policy = qualityPolicyRef.current;
    if (policy?.mode === "forced" && policy.maxResolution === "480p") {
      return "480p";
    }
    return adaptiveDownRef.current ? "480p" : "720p";
  }, []);

  const ensureIceServers = useCallback((): Promise<RTCIceServer[]> => {
    if (
      Date.now() < iceServersExpiryRef.current &&
      iceServersRef.current.length > 0
    ) {
      return Promise.resolve(iceServersRef.current);
    }
    if (iceServersPromiseRef.current) {
      return iceServersPromiseRef.current;
    }
    const promise = fetchIceServers()
      .then(({ iceServers, expiresAt }) => {
        iceServersRef.current = iceServers;
        iceServersUpdatedRef.current = new Date().toISOString();
        iceServersExpiryRef.current = expiresAt ?? Date.now() + 3.5 * 60 * 60 * 1000;
        refreshDebugInfo();
        return iceServers;
      })
      .catch((error) => {
        console.warn(
          "Failed to load TURN credentials; falling back to ICE servers",
          error,
        );
        logDebugError("TURN 凭据获取", error);
        iceServersExpiryRef.current = Date.now() + 60_000;
        return iceServersRef.current;
      })
      .finally(() => {
        iceServersPromiseRef.current = null;
      });
    iceServersPromiseRef.current = promise;
    return promise;
  }, [logDebugError, refreshDebugInfo]);

  const notifyMediaState = useCallback(() => {
    const stream = localStreamRef.current;
    const hasVideo = (stream?.getVideoTracks().length ?? 0) > 0;
    const hasAudio = (stream?.getAudioTracks().length ?? 0) > 0;
    sendPacketRef.current(
      {
        type: "media-state",
        camera: hasVideo && localCameraOnRef.current,
        microphone: hasAudio && localMicOnRef.current,
      },
      true,
    );
  }, []);

  const ensureAudioContext = useCallback((): AudioContext | null => {
    if (typeof window === "undefined") return null;
    if (!audioContextRef.current) {
      const AudioContextCtor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioContextCtor) return null;
      audioContextRef.current = new AudioContextCtor();
    }
    const context = audioContextRef.current;
    if (context.state === "suspended") {
      void context.resume().catch(() => {
        // Resumed on the next user gesture.
      });
    }
    return context;
  }, []);

  const stopAudioMonitor = useCallback((userId: string) => {
    const monitor = audioMonitorsRef.current.get(userId);
    if (!monitor) return;
    audioMonitorsRef.current.delete(userId);
    audioLevelStoreRef.current?.set(userId, 0);
    try {
      monitor.source.disconnect();
      monitor.analyser.disconnect();
      monitor.silentGain.disconnect();
    } catch {
      // Ignore nodes that are already disconnected.
    }
  }, []);

  const subscribeAudioLevel = useCallback(
    (userId: string, listener: (level: number) => void) => {
      const store = audioLevelStoreRef.current;
      if (!store) {
        listener(0);
        return () => {};
      }
      return store.subscribe(userId, listener);
    },
    [],
  );

  const syncAudioMonitor = useCallback(
    (userId: string, stream: MediaStream) => {
      const existing = audioMonitorsRef.current.get(userId);
      if (existing?.streamId === stream.id) return;
      stopAudioMonitor(userId);
      if (stream.getAudioTracks().length === 0) return;
      const context = ensureAudioContext();
      if (!context) return;
      try {
        const source = context.createMediaStreamSource(stream);
        const analyser = context.createAnalyser();
        analyser.fftSize = 256;
        const silentGain = context.createGain();
        silentGain.gain.value = 0;
        source.connect(analyser);
        analyser.connect(silentGain);
        silentGain.connect(context.destination);
        audioMonitorsRef.current.set(userId, {
          streamId: stream.id,
          source,
          analyser,
          silentGain,
          data: new Uint8Array(analyser.fftSize),
        });
      } catch (error) {
        console.warn("Failed to create audio level monitor", error);
      }
    },
    [ensureAudioContext, stopAudioMonitor],
  );

  useEffect(() => {
    if (!audioLevelsEnabled) {
      for (const userId of Array.from(audioMonitorsRef.current.keys())) {
        stopAudioMonitor(userId);
      }
      audioLevelStoreRef.current?.clear();
      return;
    }

    const desired = new Map<string, MediaStream>();
    if (selfUserId && localStream) desired.set(selfUserId, localStream);
    for (const [userId, stream] of Object.entries(remoteStreams)) {
      desired.set(userId, stream);
    }
    for (const userId of Array.from(audioMonitorsRef.current.keys())) {
      if (!desired.has(userId)) stopAudioMonitor(userId);
    }
    for (const [userId, stream] of desired) {
      syncAudioMonitor(userId, stream);
    }
    if (desired.size === 0) {
      audioLevelStoreRef.current?.clear();
      return;
    }

    const update = () => {
      const store = audioLevelStoreRef.current;
      if (!store) return;
      for (const [userId, monitor] of audioMonitorsRef.current) {
        try {
          monitor.analyser.getByteTimeDomainData(monitor.data);
        } catch {
          store.set(userId, 0);
          continue;
        }
        let sum = 0;
        const data = monitor.data;
        for (let index = 0; index < data.length; index += 1) {
          const sample = ((data[index] ?? 128) - 128) / 128;
          sum += sample * sample;
        }
        const rms = Math.sqrt(sum / data.length);
        const level = Math.min(1, rms * 3.5);
        store.set(userId, level < 0.03 ? 0 : level);
      }
    };

    update();
    const interval = window.setInterval(update, 100);
    return () => window.clearInterval(interval);
  }, [
    audioLevelsEnabled,
    localStream,
    remoteStreams,
    selfUserId,
    stopAudioMonitor,
    syncAudioMonitor,
  ]);

  useEffect(() => {
    const resume = () => {
      const context = audioContextRef.current;
      if (context?.state === "suspended") {
        void context.resume().catch(() => {
          // Ignore failed resumes.
        });
      }
    };
    document.addEventListener("pointerdown", resume);
    document.addEventListener("keydown", resume);
    return () => {
      document.removeEventListener("pointerdown", resume);
      document.removeEventListener("keydown", resume);
    };
  }, []);

  useEffect(() => {
    return () => {
      for (const userId of Array.from(audioMonitorsRef.current.keys())) {
        stopAudioMonitor(userId);
      }
      const context = audioContextRef.current;
      audioContextRef.current = null;
      if (context) {
        void context.close().catch(() => {
          // Ignore close errors.
        });
      }
    };
  }, [stopAudioMonitor]);

  const applyQualityToAll = useCallback(
    async (force = false) => {
      const resolution = getDesiredResolution();
      if (!force && appliedResolutionRef.current === resolution) return;
      appliedResolutionRef.current = resolution;

      const stream = localStreamRef.current;
      if (stream) {
        await applyLocalVideoConstraints(stream, resolution);
      }
      await Promise.all(
        Array.from(peersRef.current.values())
          .filter((entry) => !entry.closed)
          .map((entry) => applyVideoSenderBitrate(entry.pc, resolution)),
      );
    },
    [getDesiredResolution],
  );

  useEffect(() => {
    qualityPolicyRef.current = qualityPolicy;
    if (qualityPolicy?.mode === "forced" && qualityPolicy.maxResolution === "480p") {
      adaptiveDownRef.current = false;
      badStatsCountRef.current = 0;
      goodStatsCountRef.current = 0;
    }
    void applyQualityToAll();
  }, [applyQualityToAll, qualityPolicy]);

  const attachLocalTracks = useCallback(
    (pc: RTCPeerConnection, stream: MediaStream | null) => {
      if (!stream) return;
      for (const track of stream.getTracks()) {
        const alreadyAdded = pc
          .getSenders()
          .some((sender) => sender.track?.id === track.id);
        if (alreadyAdded) continue;
        try {
          pc.addTrack(track, stream);
        } catch (error) {
          console.warn("Failed to add local track", error);
        }
      }
    },
    [],
  );

  const flushPendingCandidates = useCallback(
    async (entry: PeerEntry) => {
      if (entry.closed) return;
      const pending = entry.pendingCandidates.splice(0);
      for (const candidate of pending) {
        try {
          await entry.pc.addIceCandidate(candidate);
        } catch (error) {
          if (!entry.ignoreOffer) {
            console.warn("Failed to add queued ICE candidate", error);
            logDebugError("ICE candidate", error);
          }
        }
      }
    },
    [logDebugError],
  );

  const pollStats = useCallback(async () => {
    const self = selfUserIdRef.current;
    if (!self || !activeRef.current) return;
    const entries = Array.from(peersRef.current.entries()).filter(
      ([, entry]) => !entry.closed && entry.pc.connectionState === "connected",
    );
    if (entries.length === 0) return;

    let anyRelay = false;
    let anyBandwidthLimited = false;
    let minAvailable: number | null = null;

    await Promise.all(
      entries.map(async ([peerId, entry]) => {
        try {
          const summary = await analyzePeerStats(entry.pc);
          peerDebugStatsRef.current.set(peerId, {
            relay: summary.relay,
            bandwidthLimited: summary.bandwidthLimited,
            availableOutgoingBitrate: summary.availableOutgoingBitrate,
            selectedPairState: summary.selectedPairState,
            localCandidateType: summary.localCandidateType,
            remoteCandidateType: summary.remoteCandidateType,
            localAddress: summary.localAddress,
            remoteAddress: summary.remoteAddress,
            bytesSent: summary.bytesSent,
            bytesReceived: summary.bytesReceived,
            updatedAt: new Date().toISOString(),
          });
          if (summary.relay) anyRelay = true;
          if (summary.bandwidthLimited) anyBandwidthLimited = true;
          if (summary.availableOutgoingBitrate != null) {
            minAvailable =
              minAvailable == null
                ? summary.availableOutgoingBitrate
                : Math.min(minAvailable, summary.availableOutgoingBitrate);
          }
        } catch {
          // Stats can fail transiently while a connection is changing state.
        }
      }),
    );
    refreshDebugInfo();

    if (anyRelay !== lastRelayRef.current) {
      lastRelayRef.current = anyRelay;
      sendPacketRef.current({ type: "relay-state", relay: anyRelay }, true);
    }

    const policy = qualityPolicyRef.current;
    if (policy?.mode === "forced" && policy.maxResolution === "480p") {
      badStatsCountRef.current = 0;
      goodStatsCountRef.current = 0;
      return;
    }

    const limited =
      anyBandwidthLimited ||
      (minAvailable != null &&
        minAvailable > 0 &&
        minAvailable < ADAPTIVE_DOWN_BANDWIDTH);
    const good =
      !anyBandwidthLimited &&
      (minAvailable == null || minAvailable >= ADAPTIVE_UP_BANDWIDTH);

    if (limited) {
      badStatsCountRef.current += 1;
      goodStatsCountRef.current = 0;
      if (badStatsCountRef.current >= 2 && !adaptiveDownRef.current) {
        adaptiveDownRef.current = true;
        badStatsCountRef.current = 0;
        void applyQualityToAll();
      }
    } else if (good) {
      goodStatsCountRef.current += 1;
      badStatsCountRef.current = 0;
      if (goodStatsCountRef.current >= 3 && adaptiveDownRef.current) {
        adaptiveDownRef.current = false;
        goodStatsCountRef.current = 0;
        void applyQualityToAll();
      }
    }
  }, [applyQualityToAll, refreshDebugInfo]);

  useEffect(() => {
    pollStatsRef.current = () => {
      void pollStats();
    };
  }, [pollStats]);

  const closePeer = useCallback(
    (peerId: string) => {
      const currentGeneration = peerGenerationsRef.current.get(peerId) ?? 0;
      peerGenerationsRef.current.set(peerId, currentGeneration + 1);
      peerPromisesRef.current.delete(peerId);
      pendingCandidatesRef.current.delete(peerId);

      const entry = peersRef.current.get(peerId);
      if (entry) {
        entry.closed = true;
        if (entry.iceRestartTimer != null) {
          window.clearTimeout(entry.iceRestartTimer);
          entry.iceRestartTimer = null;
        }
        peersRef.current.delete(peerId);
        entry.pc.onicecandidate = null;
        entry.pc.ontrack = null;
        entry.pc.onnegotiationneeded = null;
        entry.pc.onconnectionstatechange = null;
        entry.pc.oniceconnectionstatechange = null;
        entry.pc.onicegatheringstatechange = null;
        entry.pc.onsignalingstatechange = null;
        entry.pc.onicecandidateerror = null;
        try {
          entry.pc.close();
        } catch {
          // Ignore already-closed connections.
        }
      }
      peerDebugStatsRef.current.delete(peerId);

      setRemoteStreams((previous) => {
        if (!(peerId in previous)) return previous;
        const next = { ...previous };
        delete next[peerId];
        return next;
      });
      setPeerStates((previous) => {
        if (!(peerId in previous)) return previous;
        const next = { ...previous };
        delete next[peerId];
        return next;
      });
      setRemoteMedia((previous) => {
        if (!(peerId in previous)) return previous;
        const next = { ...previous };
        delete next[peerId];
        return next;
      });
      refreshDebugInfo();
    },
    [refreshDebugInfo],
  );

  const startPeer = useCallback(
    (
      peerId: string,
      options: StartPeerOptions,
    ): Promise<PeerEntry | null> => {
      const existing = peersRef.current.get(peerId);
      if (existing && !existing.closed) {
        return Promise.resolve(existing);
      }
      const pending = peerPromisesRef.current.get(peerId);
      if (pending) return pending;

      const generation = (peerGenerationsRef.current.get(peerId) ?? 0) + 1;
      peerGenerationsRef.current.set(peerId, generation);

      const promise = (async (): Promise<PeerEntry | null> => {
        const iceServers = await ensureIceServers();
        if ((peerGenerationsRef.current.get(peerId) ?? 0) !== generation) {
          return null;
        }

        const pc = new RTCPeerConnection({ iceServers });
        const self = selfUserIdRef.current ?? "";
        const entry: PeerEntry = {
          pc,
          polite: self > peerId,
          makingOffer: false,
          ignoreOffer: false,
          suppressNegotiation: options.suppressNegotiation ?? false,
          pendingCandidates: [],
          remoteStream: new MediaStream(),
          closed: false,
          iceRestartTimer: null,
          iceRestartAttempts: 0,
        };

        peersRef.current.set(peerId, entry);
        setPeerStates((previous) => ({
          ...previous,
          [peerId]: "connecting",
        }));
        refreshDebugInfo();

        const orphanCandidates = pendingCandidatesRef.current.get(peerId);
        if (orphanCandidates?.length) {
          entry.pendingCandidates.push(...orphanCandidates);
          pendingCandidatesRef.current.delete(peerId);
        }

        pc.onicecandidate = (event) => {
          if (entry.closed || !event.candidate) return;
          sendPacketRef.current(
            {
              type: "signal",
              to: peerId,
              data: {
                kind: "ice-candidate",
                candidate: event.candidate.toJSON(),
              },
            },
            true,
          );
        };

        pc.ontrack = (event) => {
          if (entry.closed) return;
          const stream = event.streams[0] ?? entry.remoteStream;
          if (
            !stream.getTracks().some((track) => track.id === event.track.id)
          ) {
            try {
              stream.addTrack(event.track);
            } catch {
              // Track already belongs to the stream.
            }
          }
          entry.remoteStream = stream;
          setRemoteStreams((previous) => ({
            ...previous,
            [peerId]: stream,
          }));
        };

        pc.onconnectionstatechange = () => {
          if (entry.closed) return;
          const state = pc.connectionState;
          setPeerStates((previous) => ({
            ...previous,
            [peerId]: state,
          }));
          refreshDebugInfo();
          if (state === "connected") {
            entry.iceRestartAttempts = 0;
            if (entry.iceRestartTimer != null) {
              window.clearTimeout(entry.iceRestartTimer);
              entry.iceRestartTimer = null;
            }
            pollStatsRef.current();
          } else if (state === "failed") {
            logDebugError(`peer ${peerId} connection`, "failed");
            if (entry.iceRestartTimer == null) {
              const delay = Math.min(
                2000 * 2 ** entry.iceRestartAttempts,
                30_000,
              );
              entry.iceRestartAttempts += 1;
              entry.iceRestartTimer = window.setTimeout(() => {
                entry.iceRestartTimer = null;
                if (entry.closed) return;
                try {
                  entry.pc.restartIce();
                } catch {
                  // ICE restart is best-effort.
                }
              }, delay);
            }
          }
        };

        pc.oniceconnectionstatechange = () => {
          if (entry.closed) return;
          refreshDebugInfo();
          if (pc.iceConnectionState === "failed") {
            logDebugError(
              `peer ${peerId} ICE`,
              "iceConnectionState failed",
            );
          }
        };

        pc.onicegatheringstatechange = () => {
          if (!entry.closed) refreshDebugInfo();
        };

        pc.onsignalingstatechange = () => {
          if (!entry.closed) refreshDebugInfo();
        };

        pc.onicecandidateerror = (event) => {
          if (entry.closed) return;
          const iceError = event as RTCPeerConnectionIceErrorEvent;
          logDebugError(
            `peer ${peerId} ICE candidate`,
            `${iceError.errorCode ?? ""} ${iceError.errorText ?? ""}${
              iceError.url ? ` (${iceError.url})` : ""
            }`.trim(),
          );
        };

        pc.onnegotiationneeded = async () => {
          if (
            entry.closed ||
            entry.suppressNegotiation ||
            peersRef.current.get(peerId) !== entry
          ) {
            return;
          }
          try {
            entry.makingOffer = true;
            await pc.setLocalDescription();
            const description = pc.localDescription;
            if (description?.type === "offer") {
              sendPacketRef.current(
                {
                  type: "signal",
                  to: peerId,
                  data: { kind: "offer", sdp: description.sdp },
                },
                true,
              );
            }
          } catch (error) {
            console.error("Failed to create offer", error);
            logDebugError(`peer ${peerId} offer`, error);
          } finally {
            entry.makingOffer = false;
          }
        };

        if (options.initiator) {
          const stream = localStreamRef.current;
          if (stream && stream.getTracks().length > 0) {
            attachLocalTracks(pc, stream);
          } else {
            pc.addTransceiver("audio", { direction: "recvonly" });
            pc.addTransceiver("video", { direction: "recvonly" });
          }
          await applyVideoSenderBitrate(pc, getDesiredResolution());
        }

        return entry;
      })();

      peerPromisesRef.current.set(peerId, promise);
      promise.finally(() => {
        if (peerPromisesRef.current.get(peerId) === promise) {
          peerPromisesRef.current.delete(peerId);
        }
      });
      return promise;
    },
    [
      attachLocalTracks,
      ensureIceServers,
      getDesiredResolution,
      logDebugError,
      refreshDebugInfo,
    ],
  );

  const handleOffer = useCallback(
    async (from: string, sdp: string) => {
      let entry = peersRef.current.get(from);
      if (
        entry &&
        (entry.closed ||
          entry.pc.connectionState === "failed" ||
          entry.pc.connectionState === "closed")
      ) {
        closePeer(from);
        entry = undefined;
      }
      if (!entry) {
        entry =
          (await startPeer(from, {
            initiator: false,
            suppressNegotiation: true,
          })) ?? undefined;
      }
      if (!entry) return;

      const pc = entry.pc;
      const offerCollision =
        entry.makingOffer || pc.signalingState !== "stable";
      const ignoreOffer = !entry.polite && offerCollision;
      if (ignoreOffer) return;
      entry.ignoreOffer = !entry.polite && offerCollision;

      try {
        entry.suppressNegotiation = true;
        await pc.setRemoteDescription({ type: "offer", sdp });
        attachLocalTracks(pc, localStreamRef.current);
        await applyVideoSenderBitrate(pc, getDesiredResolution());
        await flushPendingCandidates(entry);
        await pc.setLocalDescription();
        const description = pc.localDescription;
        if (description?.type === "answer") {
          sendPacketRef.current(
            {
              type: "signal",
              to: from,
              data: { kind: "answer", sdp: description.sdp },
            },
            true,
          );
        }
      } catch (error) {
        console.error("Failed to handle offer", error);
        logDebugError(`peer ${from} offer`, error);
      } finally {
        entry.suppressNegotiation = false;
        refreshDebugInfo();
      }
    },
    [
      attachLocalTracks,
      closePeer,
      flushPendingCandidates,
      getDesiredResolution,
      logDebugError,
      refreshDebugInfo,
      startPeer,
    ],
  );

  const handleAnswer = useCallback(
    async (from: string, sdp: string) => {
      const entry = peersRef.current.get(from);
      if (!entry || entry.closed) return;
      if (entry.pc.signalingState !== "have-local-offer") return;
      try {
        await entry.pc.setRemoteDescription({ type: "answer", sdp });
        await flushPendingCandidates(entry);
      } catch (error) {
        console.error("Failed to handle answer", error);
        logDebugError(`peer ${from} answer`, error);
      } finally {
        refreshDebugInfo();
      }
    },
    [flushPendingCandidates, logDebugError, refreshDebugInfo],
  );

  const handleCandidate = useCallback(
    async (from: string, candidate: RTCIceCandidateInit) => {
      const entry = peersRef.current.get(from);
      if (!entry || entry.closed) {
        const pending = pendingCandidatesRef.current.get(from) ?? [];
        pending.push(candidate);
        pendingCandidatesRef.current.set(from, pending.slice(-50));
        return;
      }
      if (entry.pc.remoteDescription) {
        try {
          await entry.pc.addIceCandidate(candidate);
        } catch (error) {
          if (!entry.ignoreOffer) {
            console.warn("Failed to add ICE candidate", error);
            logDebugError(`peer ${from} ICE candidate`, error);
          }
        }
        refreshDebugInfo();
      } else {
        entry.pendingCandidates.push(candidate);
        refreshDebugInfo();
      }
    },
    [logDebugError, refreshDebugInfo],
  );

  const handleSignal = useCallback(
    (from: string, data: unknown) => {
      const self = selfUserIdRef.current;
      if (!self || from === self) return;
      const kind = attachmentKind(data);
      if (kind === "offer") {
        const sdp = (data as { sdp?: unknown }).sdp;
        if (typeof sdp === "string") void handleOffer(from, sdp);
      } else if (kind === "answer") {
        const sdp = (data as { sdp?: unknown }).sdp;
        if (typeof sdp === "string") void handleAnswer(from, sdp);
      } else if (kind === "ice-candidate") {
        const candidate = (data as { candidate?: unknown }).candidate;
        if (candidate && typeof candidate === "object") {
          void handleCandidate(from, candidate as RTCIceCandidateInit);
        }
      }
    },
    [handleAnswer, handleCandidate, handleOffer],
  );

  const handleParticipantJoined = useCallback(
    (userId: string) => {
      const self = selfUserIdRef.current;
      if (!self || userId === self) return;
      closePeer(userId);
      void startPeer(userId, { initiator: true });
      notifyMediaState();
    },
    [closePeer, notifyMediaState, startPeer],
  );

  const handleParticipantLeft = useCallback(
    (userId: string) => {
      closePeer(userId);
    },
    [closePeer],
  );

  const handleRoomState = useCallback(
    (onlineUserIds: string[]) => {
      const self = selfUserIdRef.current;
      if (!self) return;
      const onlineSet = new Set(onlineUserIds);
      for (const peerId of Array.from(peersRef.current.keys())) {
        if (!onlineSet.has(peerId)) closePeer(peerId);
      }
      setRemoteMedia((previous) => {
        let changed = false;
        const next = { ...previous };
        for (const userId of Object.keys(next)) {
          if (!onlineSet.has(userId)) {
            delete next[userId];
            changed = true;
          }
        }
        return changed ? next : previous;
      });
      notifyMediaState();
    },
    [closePeer, notifyMediaState],
  );

  const handleMediaState = useCallback(
    (from: string, camera: boolean, microphone: boolean) => {
      if (from === selfUserIdRef.current) return;
      setRemoteMedia((previous) => ({
        ...previous,
        [from]: { camera, microphone },
      }));
    },
    [],
  );

  const toggleCamera = useCallback(() => {
    const tracks = localStreamRef.current?.getVideoTracks() ?? [];
    if (tracks.length === 0) {
      setMediaError("摄像头不可用");
      return;
    }
    const next = !localCameraOnRef.current;
    localCameraOnRef.current = next;
    for (const track of tracks) {
      track.enabled = next;
    }
    setLocalCameraOn(next);
    notifyMediaState();
  }, [notifyMediaState]);

  const toggleMic = useCallback(() => {
    const tracks = localStreamRef.current?.getAudioTracks() ?? [];
    if (tracks.length === 0) {
      setMediaError("麦克风不可用");
      return;
    }
    const next = !localMicOnRef.current;
    localMicOnRef.current = next;
    for (const track of tracks) {
      track.enabled = next;
    }
    setLocalMicOn(next);
    notifyMediaState();
  }, [notifyMediaState]);

  const requestLocalMedia = useCallback(async () => {
    if (!activeRef.current) return;
    setMediaLoading(true);
    setMediaError(null);

    try {
      const result = await acquireLocalMedia();
      if (!activeRef.current) {
        result.stream?.getTracks().forEach((track) => track.stop());
        return;
      }

      if (!result.stream) {
        setLocalStream(null);
        localStreamRef.current = null;
        localCameraOnRef.current = false;
        localMicOnRef.current = false;
        setLocalCameraOn(false);
        setLocalMicOn(false);
        if (result.error) setMediaError(result.error);
        notifyMediaState();
        return;
      }

      const stream = result.stream;
      const hasVideo = stream.getVideoTracks().length > 0;
      const hasAudio = stream.getAudioTracks().length > 0;
      for (const track of stream.getTracks()) {
        track.enabled = true;
      }
      localStreamRef.current = stream;
      localCameraOnRef.current = hasVideo;
      localMicOnRef.current = hasAudio;
      setLocalStream(stream);
      setLocalCameraOn(hasVideo);
      setLocalMicOn(hasAudio);
      if (result.error) setMediaError(result.error);

      appliedResolutionRef.current = null;
      await applyQualityToAll(true);

      for (const entry of peersRef.current.values()) {
        if (entry.closed) continue;
        attachLocalTracks(entry.pc, stream);
        await applyVideoSenderBitrate(entry.pc, getDesiredResolution());
      }
      notifyMediaState();
    } catch (error) {
      console.error("Failed to acquire local media", error);
      logDebugError("本地媒体获取", error);
      setMediaError(
        error instanceof Error
          ? error.message
          : "无法访问摄像头/麦克风，你仍可观看视频和聊天",
      );
    } finally {
      setMediaLoading(false);
    }
  }, [
    applyQualityToAll,
    attachLocalTracks,
    getDesiredResolution,
    logDebugError,
    notifyMediaState,
  ]);

  const retryLocalMedia = useCallback(() => {
    void requestLocalMedia();
  }, [requestLocalMedia]);

  useEffect(() => {
    if (!active || !selfUserId) return;

    void ensureIceServers();
    void requestLocalMedia();

    const interval = window.setInterval(() => {
      pollStatsRef.current();
    }, STATS_POLL_INTERVAL_MS);

    return () => {
      window.clearInterval(interval);
      for (const track of localStreamRef.current?.getTracks() ?? []) {
        track.stop();
      }
      localStreamRef.current = null;
      localCameraOnRef.current = false;
      localMicOnRef.current = false;
      for (const peerId of Array.from(peersRef.current.keys())) {
        closePeer(peerId);
      }
      for (const peerId of Array.from(peerPromisesRef.current.keys())) {
        closePeer(peerId);
      }
      pendingCandidatesRef.current.clear();
      appliedResolutionRef.current = null;
      adaptiveDownRef.current = false;
      badStatsCountRef.current = 0;
      goodStatsCountRef.current = 0;
      lastRelayRef.current = null;

      setLocalStream(null);
      setLocalCameraOn(false);
      setLocalMicOn(false);
      setRemoteStreams({});
      setPeerStates({});
      setRemoteMedia({});
      audioLevelStoreRef.current?.clear();
      setMediaError(null);
      peerDebugStatsRef.current.clear();
      debugErrorsRef.current = [];
      lastDebugErrorRef.current = null;
      lastDebugSignatureRef.current = null;
      debugStoreRef.current?.set({
        iceServers: iceServersDebugRef.current.summary,
        iceServersUpdatedAt: iceServersUpdatedRef.current,
        iceTransportPolicy: "all",
        peers: [],
        errors: [],
        updatedAt: new Date().toISOString(),
      });
    };
  }, [
    active,
    closePeer,
    ensureIceServers,
    requestLocalMedia,
    selfUserId,
  ]);

  return {
    localStream,
    localCameraOn,
    localMicOn,
    mediaLoading,
    mediaError,
    remoteStreams,
    peerStates,
    remoteMedia,
    subscribeDebugInfo,
    getDebugInfo,
    subscribeAudioLevel,
    toggleCamera,
    toggleMic,
    retryLocalMedia,
    handleRoomState,
    handleParticipantJoined,
    handleParticipantLeft,
    handleSignal,
    handleMediaState,
  };
}
