import { useCallback, useEffect, useRef, useState } from "react";

import {
  acquireLocalMedia,
  analyzePeerStats,
  applyLocalVideoConstraints,
  applyVideoSenderBitrate,
  fetchIceServers,
  type VideoResolutionKey,
} from "@/lib/room/media";
import type { QualityPolicy } from "@/lib/room/types";

const STATS_POLL_INTERVAL_MS = 3000;
const ADAPTIVE_DOWN_BANDWIDTH = 900_000;
const ADAPTIVE_UP_BANDWIDTH = 1_200_000;
const FALLBACK_STUN: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
];

interface PeerEntry {
  pc: RTCPeerConnection;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  suppressNegotiation: boolean;
  pendingCandidates: RTCIceCandidateInit[];
  remoteStream: MediaStream;
  closed: boolean;
}

interface StartPeerOptions {
  initiator: boolean;
  suppressNegotiation?: boolean;
}

export interface RemoteMediaState {
  camera: boolean;
  microphone: boolean;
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

  const localStreamRef = useRef<MediaStream | null>(null);
  const localCameraOnRef = useRef(false);
  const localMicOnRef = useRef(false);
  const activeRef = useRef(active);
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

  const appliedResolutionRef = useRef<VideoResolutionKey | null>(null);
  const adaptiveDownRef = useRef(false);
  const badStatsCountRef = useRef(0);
  const goodStatsCountRef = useRef(0);
  const lastRelayRef = useRef<boolean | null>(null);
  const pollStatsRef = useRef<() => void>(() => {});

  useEffect(() => {
    activeRef.current = active;
  }, [active]);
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
        iceServersExpiryRef.current = expiresAt ?? Date.now() + 3.5 * 60 * 60 * 1000;
        return iceServers;
      })
      .catch((error) => {
        console.warn(
          "Failed to load TURN credentials; falling back to STUN",
          error,
        );
        iceServersExpiryRef.current = Date.now() + 60_000;
        return iceServersRef.current;
      })
      .finally(() => {
        iceServersPromiseRef.current = null;
      });
    iceServersPromiseRef.current = promise;
    return promise;
  }, []);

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

  const flushPendingCandidates = useCallback(async (entry: PeerEntry) => {
    if (entry.closed) return;
    const pending = entry.pendingCandidates.splice(0);
    for (const candidate of pending) {
      try {
        await entry.pc.addIceCandidate(candidate);
      } catch (error) {
        if (!entry.ignoreOffer) {
          console.warn("Failed to add queued ICE candidate", error);
        }
      }
    }
  }, []);

  const pollStats = useCallback(async () => {
    const self = selfUserIdRef.current;
    if (!self || !activeRef.current) return;
    const entries = Array.from(peersRef.current.values()).filter(
      (entry) => !entry.closed && entry.pc.connectionState === "connected",
    );
    if (entries.length === 0) return;

    let anyRelay = false;
    let anyBandwidthLimited = false;
    let minAvailable: number | null = null;

    await Promise.all(
      entries.map(async (entry) => {
        try {
          const summary = await analyzePeerStats(entry.pc);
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
  }, [applyQualityToAll]);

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
        peersRef.current.delete(peerId);
        entry.pc.onicecandidate = null;
        entry.pc.ontrack = null;
        entry.pc.onnegotiationneeded = null;
        entry.pc.onconnectionstatechange = null;
        try {
          entry.pc.close();
        } catch {
          // Ignore already-closed connections.
        }
      }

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
    },
    [],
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
        };

        peersRef.current.set(peerId, entry);
        setPeerStates((previous) => ({
          ...previous,
          [peerId]: "connecting",
        }));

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
          if (state === "connected") {
            pollStatsRef.current();
          } else if (state === "failed") {
            try {
              pc.restartIce();
            } catch {
              // ICE restart is best-effort.
            }
          }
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
    [attachLocalTracks, ensureIceServers, getDesiredResolution],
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
      } finally {
        entry.suppressNegotiation = false;
      }
    },
    [
      attachLocalTracks,
      closePeer,
      flushPendingCandidates,
      getDesiredResolution,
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
      }
    },
    [flushPendingCandidates],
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
          }
        }
      } else {
        entry.pendingCandidates.push(candidate);
      }
    },
    [],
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
      setMediaError(null);
    };
  }, [active, closePeer, ensureIceServers, requestLocalMedia, selfUserId]);

  return {
    localStream,
    localCameraOn,
    localMicOn,
    mediaLoading,
    mediaError,
    remoteStreams,
    peerStates,
    remoteMedia,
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
