export type VideoResolutionKey = "720p" | "480p";
export type VideoAspectRatioKey = "4:3" | "16:9" | "9:16";

export const VIDEO_ASPECT_RATIOS: Record<VideoAspectRatioKey, number> = {
  "4:3": 4 / 3,
  "16:9": 16 / 9,
  "9:16": 9 / 16,
};

export const VIDEO_QUALITY_PRESETS: Record<
  VideoResolutionKey,
  { maxShortEdge: number; maxBitrate: number }
> = {
  "720p": { maxShortEdge: 720, maxBitrate: 1_500_000 },
  "480p": { maxShortEdge: 480, maxBitrate: 800_000 },
};

function toEven(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
}

export function getVideoCaptureDimensions(
  resolution: VideoResolutionKey,
  aspectRatio: VideoAspectRatioKey,
): { width: number; height: number } {
  const shortEdge = VIDEO_QUALITY_PRESETS[resolution].maxShortEdge;
  const ratio = VIDEO_ASPECT_RATIOS[aspectRatio];
  if (ratio < 1) {
    return {
      width: shortEdge,
      height: toEven(shortEdge / ratio),
    };
  }
  return {
    width: toEven(shortEdge * ratio),
    height: shortEdge,
  };
}

export function videoAspectRatioCss(aspectRatio: VideoAspectRatioKey): string {
  return aspectRatio.replace(":", " / ");
}

function isMobileDevice(): boolean {
  if (typeof window === "undefined") return false;
  const coarsePointer = window.matchMedia?.("(pointer: coarse)").matches ?? false;
  const mobileAgent =
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent ?? "");
  return coarsePointer || mobileAgent;
}

export function detectVideoCaptureAspectRatio(): VideoAspectRatioKey {
  if (typeof window === "undefined" || !isMobileDevice()) return "4:3";
  const portrait = window.matchMedia?.("(orientation: portrait)").matches;
  if (typeof portrait === "boolean") return portrait ? "9:16" : "16:9";
  return window.innerHeight >= window.innerWidth ? "9:16" : "16:9";
}

export function detectDisplayAspectRatio(): VideoAspectRatioKey {
  return "4:3";
}

export function isMobileRoomDevice(): boolean {
  return isMobileDevice();
}

export interface AcquiredLocalMedia {
  stream: MediaStream | null;
  error: string | null;
}

function buildVideoConstraints(
  aspectRatio: VideoAspectRatioKey,
  exactAspect = false,
): MediaTrackConstraints {
  const { width, height } = getVideoCaptureDimensions("720p", aspectRatio);
  const ratio = VIDEO_ASPECT_RATIOS[aspectRatio];
  return {
    width: { ideal: width },
    height: { ideal: height },
    aspectRatio: exactAspect ? { exact: ratio } : { ideal: ratio },
    frameRate: { ideal: 24, max: 30 },
  };
}

const DEFAULT_AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

export async function acquireLocalMedia(
  aspectRatio: VideoAspectRatioKey = "4:3",
): Promise<AcquiredLocalMedia> {
  if (!navigator.mediaDevices?.getUserMedia) {
    return {
      stream: null,
      error: "当前浏览器不支持摄像头/麦克风访问",
    };
  }

  try {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: buildVideoConstraints(aspectRatio, true),
        audio: DEFAULT_AUDIO_CONSTRAINTS,
      });
    } catch {
      stream = await navigator.mediaDevices.getUserMedia({
        video: buildVideoConstraints(aspectRatio),
        audio: DEFAULT_AUDIO_CONSTRAINTS,
      });
    }
    return { stream, error: null };
  } catch (videoError) {
    const name =
      videoError instanceof DOMException ? videoError.name : "UnknownError";
    if (name === "NotAllowedError" || name === "SecurityError") {
      return {
        stream: null,
        error: "无法访问摄像头/麦克风，你仍可观看视频和聊天",
      };
    }

    try {
      const audioStream = await navigator.mediaDevices.getUserMedia({
        audio: DEFAULT_AUDIO_CONSTRAINTS,
      });
      return {
        stream: audioStream,
        error: "无法开启摄像头，已仅使用音频",
      };
    } catch {
      return {
        stream: null,
        error: "无法访问摄像头/麦克风，你仍可观看视频和聊天",
      };
    }
  }
}

export const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  // STUN
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
  { urls: "stun:global.stun.twilio.com:3478" },
  // Public open-relay TURN fallback
  {
    urls: [
      "turn:openrelay.metered.ca:80",
      "turn:openrelay.metered.ca:443",
      "turns:openrelay.metered.ca:443",
    ],
    username: "openrelayproject",
    credential: "openrelayproject",
  },
];

export async function fetchIceServers(): Promise<{
  iceServers: RTCIceServer[];
  expiresAt: number | null;
}> {
  const servers: RTCIceServer[] = [...DEFAULT_ICE_SERVERS];
  const response = await fetch("/api/turn-credentials", {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch TURN credentials (${response.status})`);
  }
  const data = (await response.json()) as {
    iceServers?: RTCIceServer[];
    expiresAt?: number;
  };
  if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
    servers.push(...data.iceServers);
  }
  const expiresAt =
    typeof data.expiresAt === "number"
      ? data.expiresAt * 1000 - 5 * 60 * 1000
      : null;
  return { iceServers: servers, expiresAt };
}

export async function applyLocalVideoConstraints(
  stream: MediaStream,
  resolution: VideoResolutionKey,
  aspectRatio: VideoAspectRatioKey = "4:3",
  frameRate = 24,
): Promise<void> {
  const { width, height } = getVideoCaptureDimensions(resolution, aspectRatio);
  const ratio = VIDEO_ASPECT_RATIOS[aspectRatio];
  for (const track of stream.getVideoTracks()) {
    if (track.readyState !== "live") continue;
    try {
      await track.applyConstraints({
        width: { ideal: width },
        height: { ideal: height },
        aspectRatio: { exact: ratio },
        frameRate: { ideal: frameRate, max: 30 },
      });
    } catch {
      try {
        await track.applyConstraints({
          width: { ideal: width },
          height: { ideal: height },
          aspectRatio: { ideal: ratio },
          frameRate: { ideal: frameRate, max: 30 },
        });
      } catch (error) {
        console.warn("Failed to apply video constraints", error);
      }
    }
  }
}

export async function applyVideoSenderBitrate(
  pc: RTCPeerConnection,
  resolution: VideoResolutionKey,
): Promise<void> {
  const maxBitrate = VIDEO_QUALITY_PRESETS[resolution].maxBitrate;
  for (const sender of pc.getSenders()) {
    if (sender.track?.kind !== "video") continue;
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      for (const encoding of params.encodings) {
        encoding.maxBitrate = maxBitrate;
      }
      await sender.setParameters(params);
    } catch (error) {
      console.warn("Failed to set video sender bitrate", error);
    }
  }
}

export interface SelectedCandidatePairStats {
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

export interface PeerStatsSummary {
  relay: boolean;
  bandwidthLimited: boolean;
  availableOutgoingBitrate: number | null;
  selectedPair: SelectedCandidatePairStats | null;
  rttMs: number | null;
  videoFps: number | null;
  videoFrames: number | null;
  videoBytesReceived: number | null;
  packetsLost: number | null;
  packetsReceived: number | null;
  packetLossPercent: number | null;
}

type StatsRecord = Record<string, unknown>;

function getNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function getString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function getCandidateAddress(candidate: StatsRecord | undefined): string | null {
  if (!candidate) return null;
  return getString(candidate.address) ?? getString(candidate.ip);
}

export async function analyzePeerStats(
  pc: RTCPeerConnection,
): Promise<PeerStatsSummary> {
  const stats = await pc.getStats();
  const reports = new Map<string, StatsRecord>();
  stats.forEach((report) => {
    reports.set(report.id, report as unknown as StatsRecord);
  });

  let selectedPair: StatsRecord | null = null;
  for (const report of reports.values()) {
    if (report.type === "transport") {
      const pairId = getString(report.selectedCandidatePairId);
      if (pairId) {
        const pair = reports.get(pairId);
        if (pair) selectedPair = pair;
      }
    }
  }
  if (!selectedPair) {
    for (const report of reports.values()) {
      if (
        report.type === "candidate-pair" &&
        report.state === "succeeded" &&
        (report.nominated === true || report.selected === true)
      ) {
        selectedPair = report;
        break;
      }
    }
  }
  if (!selectedPair) {
    for (const report of reports.values()) {
      if (report.type === "candidate-pair" && report.state === "succeeded") {
        selectedPair = report;
        break;
      }
    }
  }

  const localCandidateId = selectedPair
    ? getString(selectedPair.localCandidateId)
    : null;
  const remoteCandidateId = selectedPair
    ? getString(selectedPair.remoteCandidateId)
    : null;
  const localCandidate = localCandidateId
    ? reports.get(localCandidateId)
    : undefined;
  const remoteCandidate = remoteCandidateId
    ? reports.get(remoteCandidateId)
    : undefined;

  const localCandidateType = getString(localCandidate?.candidateType);
  const remoteCandidateType = getString(remoteCandidate?.candidateType);
  const relay =
    localCandidateType === "relay" || remoteCandidateType === "relay";
  const availableOutgoingBitrate = selectedPair
    ? getNumber(selectedPair.availableOutgoingBitrate)
    : null;

  let bandwidthLimited = false;
  let inboundVideoFps: number | null = null;
  let outboundVideoFps: number | null = null;
  let inboundFramesDecoded: number | null = null;
  let outboundFramesSent: number | null = null;
  let inboundVideoBytes: number | null = null;
  let outboundBytes = 0;
  let inboundBytes = 0;
  let hasOutboundBytes = false;
  let hasInboundBytes = false;
  let packetsLost = 0;
  let packetsReceived = 0;
  let hasPacketStats = false;
  let remoteRttSum = 0;
  let remoteRttCount = 0;
  let remoteLossSum = 0;
  let remoteLossCount = 0;

  for (const report of reports.values()) {
    if (report.type === "outbound-rtp") {
      const kind = getString(report.kind) ?? getString(report.mediaType);
      if (kind !== "video") continue;
      if (getString(report.qualityLimitationReason) === "bandwidth") {
        bandwidthLimited = true;
      }
      const fps = getNumber(report.framesPerSecond);
      if (fps != null) outboundVideoFps = fps;
      const framesSent = getNumber(report.framesSent);
      if (framesSent != null) outboundFramesSent = framesSent;
      const bytesSent = getNumber(report.bytesSent);
      if (bytesSent != null) {
        outboundBytes += bytesSent;
        hasOutboundBytes = true;
      }
    } else if (report.type === "inbound-rtp") {
      const kind = getString(report.kind) ?? getString(report.mediaType);
      const lost = getNumber(report.packetsLost);
      const received = getNumber(report.packetsReceived);
      if (lost != null || received != null) {
        hasPacketStats = true;
        packetsLost += Math.max(0, lost ?? 0);
        packetsReceived += Math.max(0, received ?? 0);
      }
      if (kind !== "video") continue;
      const fps = getNumber(report.framesPerSecond);
      if (fps != null) inboundVideoFps = fps;
      const framesDecoded = getNumber(report.framesDecoded);
      if (framesDecoded != null) inboundFramesDecoded = framesDecoded;
      const bytesReceived = getNumber(report.bytesReceived);
      if (bytesReceived != null) {
        inboundVideoBytes = (inboundVideoBytes ?? 0) + bytesReceived;
        inboundBytes += bytesReceived;
        hasInboundBytes = true;
      }
    } else if (report.type === "remote-inbound-rtp") {
      const roundTripTime = getNumber(report.roundTripTime);
      if (roundTripTime != null) {
        remoteRttSum += roundTripTime;
        remoteRttCount += 1;
      }
      const fractionLost = getNumber(report.fractionLost);
      if (fractionLost != null) {
        remoteLossSum += fractionLost;
        remoteLossCount += 1;
      }
    }
  }

  if (
    availableOutgoingBitrate != null &&
    availableOutgoingBitrate > 0 &&
    availableOutgoingBitrate < 800_000
  ) {
    bandwidthLimited = true;
  }

  let rttMs: number | null = null;
  const pairRtt = selectedPair
    ? getNumber(selectedPair.currentRoundTripTime)
    : null;
  if (pairRtt != null) {
    rttMs = pairRtt * 1000;
  } else if (remoteRttCount > 0) {
    rttMs = (remoteRttSum / remoteRttCount) * 1000;
  }

  let packetLossPercent: number | null = null;
  if (hasPacketStats && packetsLost + packetsReceived > 0) {
    packetLossPercent = (packetsLost / (packetsLost + packetsReceived)) * 100;
  } else if (remoteLossCount > 0) {
    packetLossPercent = (remoteLossSum / remoteLossCount) * 100;
  }

  const pairBytesSent = selectedPair ? getNumber(selectedPair.bytesSent) : null;
  const pairBytesReceived = selectedPair
    ? getNumber(selectedPair.bytesReceived)
    : null;

  return {
    relay,
    bandwidthLimited,
    availableOutgoingBitrate,
    selectedPair: selectedPair
      ? {
          state: getString(selectedPair.state),
          localCandidateType,
          remoteCandidateType,
          localProtocol: getString(localCandidate?.protocol),
          remoteProtocol: getString(remoteCandidate?.protocol),
          localAddress: getCandidateAddress(localCandidate),
          remoteAddress: getCandidateAddress(remoteCandidate),
          localPort: getNumber(localCandidate?.port),
          remotePort: getNumber(remoteCandidate?.port),
          bytesSent: pairBytesSent ?? (hasOutboundBytes ? outboundBytes : null),
          bytesReceived:
            pairBytesReceived ?? (hasInboundBytes ? inboundBytes : null),
          availableOutgoingBitrate,
          currentRoundTripTime: pairRtt,
        }
      : null,
    rttMs,
    videoFps: inboundVideoFps != null && inboundVideoFps > 0
      ? inboundVideoFps
      : (outboundVideoFps ?? inboundVideoFps),
    videoFrames:
      inboundFramesDecoded != null && inboundFramesDecoded > 0
        ? inboundFramesDecoded
        : (outboundFramesSent ?? inboundFramesDecoded),
    videoBytesReceived: inboundVideoBytes,
    packetsLost: hasPacketStats ? packetsLost : null,
    packetsReceived: hasPacketStats ? packetsReceived : null,
    packetLossPercent,
  };
}
