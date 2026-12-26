import { useEffect, useState } from "react";

type AudioContextWindow = Window & {
  webkitAudioContext?: typeof AudioContext;
};

const LEVELS = 5;
const SAMPLE_COUNT = 512;
const MIN_DB = -55;
const DECAY_PER_MS = 1 / 800;

let sharedContext: AudioContext | null = null;
let sharedContextUsers = 0;

function acquireAudioContext(): AudioContext | null {
  if (sharedContext && sharedContext.state !== "closed") {
    sharedContextUsers += 1;
    return sharedContext;
  }
  const AudioContextClass =
    window.AudioContext ?? (window as AudioContextWindow).webkitAudioContext;
  if (!AudioContextClass) return null;
  sharedContext = new AudioContextClass();
  sharedContextUsers = 1;
  return sharedContext;
}

function releaseAudioContext(context: AudioContext): void {
  sharedContextUsers = Math.max(0, sharedContextUsers - 1);
  if (sharedContextUsers === 0 && sharedContext === context) {
    sharedContext = null;
    void context.close().catch(() => {});
  }
}

function computeNormalizedLevel(buffer: Uint8Array): number {
  let sum = 0;
  for (let index = 0; index < buffer.length; index += 1) {
    const sample = (buffer[index] - 128) / 128;
    sum += sample * sample;
  }
  const rms = Math.sqrt(sum / buffer.length);
  if (rms <= 0.00001) return 0;
  const db = 20 * Math.log10(rms);
  return Math.max(0, Math.min(1, (db - MIN_DB) / -MIN_DB));
}

function useStreamVolumeLevel(
  stream: MediaStream | null,
  enabled: boolean,
): number {
  const [level, setLevel] = useState(0);
  const [trackVersion, setTrackVersion] = useState(0);

  useEffect(() => {
    if (!stream) return;
    const handleTracksChanged = () =>
      setTrackVersion((previous) => previous + 1);
    stream.addEventListener("addtrack", handleTracksChanged);
    stream.addEventListener("removetrack", handleTracksChanged);
    return () => {
      stream.removeEventListener("addtrack", handleTracksChanged);
      stream.removeEventListener("removetrack", handleTracksChanged);
    };
  }, [stream]);

  useEffect(() => {
    if (!stream || !enabled || stream.getAudioTracks().length === 0) {
      setLevel(0);
      return;
    }
    const context = acquireAudioContext();
    if (!context) return;

    const analyser = context.createAnalyser();
    analyser.fftSize = SAMPLE_COUNT;
    analyser.smoothingTimeConstant = 0.3;
    const source = context.createMediaStreamSource(stream);
    const silentGain = context.createGain();
    silentGain.gain.value = 0;
    source.connect(analyser);
    analyser.connect(silentGain);
    silentGain.connect(context.destination);

    const buffer = new Uint8Array(analyser.fftSize);
    let frameId = 0;
    let smoothed = 0;
    let previousTime = performance.now();
    let lastLevel = 0;

    const resume = () => {
      if (context.state === "suspended") {
        void context.resume().catch(() => {});
      }
    };
    resume();
    window.addEventListener("pointerdown", resume);
    window.addEventListener("touchstart", resume, { passive: true });

    const tick = () => {
      analyser.getByteTimeDomainData(buffer);
      const normalized = computeNormalizedLevel(buffer);
      const now = performance.now();
      const elapsed = Math.min(100, now - previousTime);
      previousTime = now;
      smoothed = Math.max(normalized, smoothed - elapsed * DECAY_PER_MS);
      const nextLevel =
        smoothed <= 0 ? 0 : Math.min(LEVELS, Math.ceil(smoothed * LEVELS));
      if (nextLevel !== lastLevel) {
        lastLevel = nextLevel;
        setLevel(nextLevel);
      }
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(frameId);
      window.removeEventListener("pointerdown", resume);
      window.removeEventListener("touchstart", resume);
      source.disconnect();
      analyser.disconnect();
      silentGain.disconnect();
      releaseAudioContext(context);
    };
  }, [stream, enabled, trackVersion]);

  return level;
}

export function VolumeMeter({
  stream,
  enabled,
  compact = false,
  className = "",
}: {
  stream: MediaStream | null;
  enabled: boolean;
  compact?: boolean;
  className?: string;
}) {
  const level = useStreamVolumeLevel(stream, enabled);
  const width = compact ? 3 : 4;
  const baseHeight = compact ? 5 : 6;
  const step = compact ? 2 : 2.5;

  return (
    <div
      className={`flex shrink-0 items-end gap-0.5 ${className}`}
      role="meter"
      aria-label="音量"
      aria-valuemin={0}
      aria-valuemax={LEVELS}
      aria-valuenow={level}
    >
      {Array.from({ length: LEVELS }, (_, index) => {
        const height = Math.round(baseHeight + index * step);
        const active = index < level;
        return (
          <span
            key={index}
            style={{ width, height }}
            className={`rounded-xs transition-colors ${
              active ? "bg-emerald-400" : "bg-white/25"
            }`}
            aria-hidden="true"
          />
        );
      })}
    </div>
  );
}
