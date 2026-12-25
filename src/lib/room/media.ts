export type VideoResolutionKey = "720p" | "480p";

export const VIDEO_QUALITY_PRESETS: Record<
  VideoResolutionKey,
  { width: number; height: number; maxBitrate: number }
> = {
  "720p": { width: 1280, height: 720, maxBitrate: 1_500_000 },
  "480p": { width: 854, height: 480, maxBitrate: 800_000 },
};

export interface AcquiredLocalMedia {
  stream: MediaStream | null;
  error: string | null;
}

const DEFAULT_VIDEO_CONSTRAINTS: MediaTrackConstraints = {
  width: { ideal: VIDEO_QUALITY_PRESETS["720p"].width },
  height: { ideal: VIDEO_QUALITY_PRESETS["720p"].height },
  frameRate: { ideal: 24, max: 30 },
};

const DEFAULT_AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

export async function acquireLocalMedia(): Promise<AcquiredLocalMedia> {
  if (!navigator.mediaDevices?.getUserMedia) {
    return {
      stream: null,
      error: "当前浏览器不支持摄像头/麦克风访问",
    };
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: DEFAULT_VIDEO_CONSTRAINTS,
      audio: DEFAULT_AUDIO_CONSTRAINTS,
    });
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
  frameRate = 24,
): Promise<void> {
  const preset = VIDEO_QUALITY_PRESETS[resolution];
  for (const track of stream.getVideoTracks()) {
    if (track.readyState !== "live") continue;
    try {
      await track.applyConstraints({
        width: { ideal: preset.width },
        height: { ideal: preset.height },
        frameRate: { ideal: frameRate, max: 30 },
      });
    } catch (error) {
      console.warn("Failed to apply video constraints", error);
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

export interface PeerStatsSummary {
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
}

type StatsRecord = Record<string, unknown>;

function getNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function getString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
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

  let relay = false;
  let availableOutgoingBitrate: number | null = null;
  let selectedPairState: string | null = null;
  let localCandidateType: string | null = null;
  let remoteCandidateType: string | null = null;
  let localAddress: string | null = null;
  let remoteAddress: string | null = null;
  let bytesSent: number | null = null;
  let bytesReceived: number | null = null;
  if (selectedPair) {
    selectedPairState = getString(selectedPair.state);
    const localCandidateId = getString(selectedPair.localCandidateId);
    const localCandidate = localCandidateId
      ? reports.get(localCandidateId)
      : undefined;
    const remoteCandidateId = getString(selectedPair.remoteCandidateId);
    const remoteCandidate = remoteCandidateId
      ? reports.get(remoteCandidateId)
      : undefined;
    relay = localCandidate?.candidateType === "relay";
    localCandidateType = getString(localCandidate?.candidateType);
    remoteCandidateType = getString(remoteCandidate?.candidateType);
    localAddress =
      getString(localCandidate?.address) ?? getString(localCandidate?.ip);
    remoteAddress =
      getString(remoteCandidate?.address) ?? getString(remoteCandidate?.ip);
    bytesSent = getNumber(selectedPair.bytesSent);
    bytesReceived = getNumber(selectedPair.bytesReceived);
    availableOutgoingBitrate = getNumber(
      selectedPair.availableOutgoingBitrate,
    );
  }

  let bandwidthLimited = false;
  for (const report of reports.values()) {
    if (report.type !== "outbound-rtp") continue;
    const kind = getString(report.kind) ?? getString(report.mediaType);
    if (kind !== "video") continue;
    if (getString(report.qualityLimitationReason) === "bandwidth") {
      bandwidthLimited = true;
    }
  }
  if (
    availableOutgoingBitrate != null &&
    availableOutgoingBitrate > 0 &&
    availableOutgoingBitrate < 800_000
  ) {
    bandwidthLimited = true;
  }

  return {
    relay,
    bandwidthLimited,
    availableOutgoingBitrate,
    selectedPairState,
    localCandidateType,
    remoteCandidateType,
    localAddress,
    remoteAddress,
    bytesSent,
    bytesReceived,
  };
}
