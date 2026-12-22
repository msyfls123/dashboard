import type { HealthExerciseRecord } from "./sync";

const CACHE_VERSION = 1;
const DAY_CACHE_TTL_SECONDS = 30 * 24 * 60 * 60;

export interface CachedHealthDayMetrics {
  steps: number | null;
  manualSteps: number | null;
  heartRateAvg: number | null;
  heartRateMin: number | null;
  heartRateMax: number | null;
  syncedAt: string;
}

export interface CachedHealthDay {
  version: typeof CACHE_VERSION;
  date: string;
  metrics: CachedHealthDayMetrics | null;
  exercises: HealthExerciseRecord[];
  cachedAt: string;
}

export function healthDayCacheKey(userId: string, date: string): string {
  return `health:day:v${CACHE_VERSION}:${encodeURIComponent(userId)}:${date}`;
}

function isNullableNumber(value: unknown): value is number | null {
  return value === null || typeof value === "number";
}

function parseCachedHealthDay(raw: string | null): CachedHealthDay | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;

  const record = parsed as Record<string, unknown>;
  if (
    record.version !== CACHE_VERSION ||
    typeof record.date !== "string" ||
    !Array.isArray(record.exercises)
  ) {
    return null;
  }

  let metrics: CachedHealthDayMetrics | null = null;
  if (record.metrics !== null && record.metrics !== undefined) {
    if (typeof record.metrics !== "object") return null;
    const rawMetrics = record.metrics as Record<string, unknown>;
    if (
      !isNullableNumber(rawMetrics.steps) ||
      !isNullableNumber(rawMetrics.manualSteps) ||
      !isNullableNumber(rawMetrics.heartRateAvg) ||
      !isNullableNumber(rawMetrics.heartRateMin) ||
      !isNullableNumber(rawMetrics.heartRateMax) ||
      typeof rawMetrics.syncedAt !== "string"
    ) {
      return null;
    }
    metrics = {
      steps: rawMetrics.steps,
      manualSteps: rawMetrics.manualSteps,
      heartRateAvg: rawMetrics.heartRateAvg,
      heartRateMin: rawMetrics.heartRateMin,
      heartRateMax: rawMetrics.heartRateMax,
      syncedAt: rawMetrics.syncedAt,
    };
  }

  const exercises: HealthExerciseRecord[] = [];
  for (const item of record.exercises) {
    if (!item || typeof item !== "object") return null;
    const rawExercise = item as Record<string, unknown>;
    if (
      typeof rawExercise.id !== "string" ||
      typeof rawExercise.type !== "string" ||
      (rawExercise.metricType !== "duration" &&
        rawExercise.metricType !== "reps") ||
      typeof rawExercise.amount !== "number" ||
      typeof rawExercise.recordedAt !== "string" ||
      typeof rawExercise.createdAt !== "string" ||
      typeof rawExercise.updatedAt !== "string"
    ) {
      return null;
    }
    exercises.push(rawExercise as unknown as HealthExerciseRecord);
  }

  return {
    version: CACHE_VERSION,
    date: record.date,
    metrics,
    exercises,
    cachedAt:
      typeof record.cachedAt === "string"
        ? record.cachedAt
        : new Date(0).toISOString(),
  };
}

export async function getCachedHealthDay(
  kv: KVNamespace | undefined,
  userId: string,
  date: string,
): Promise<CachedHealthDay | null> {
  if (!kv) return null;
  try {
    const raw = await kv.get(healthDayCacheKey(userId, date));
    const cached = parseCachedHealthDay(raw);
    return cached?.date === date ? cached : null;
  } catch (error) {
    console.warn("Failed to read health day cache", error);
    return null;
  }
}

export async function setCachedHealthDay(
  kv: KVNamespace | undefined,
  userId: string,
  date: string,
  day: Omit<CachedHealthDay, "version" | "date">,
): Promise<void> {
  if (!kv) return;
  const value: CachedHealthDay = {
    version: CACHE_VERSION,
    date,
    ...day,
  };
  try {
    await kv.put(healthDayCacheKey(userId, date), JSON.stringify(value), {
      expirationTtl: DAY_CACHE_TTL_SECONDS,
    });
  } catch (error) {
    console.warn("Failed to write health day cache", error);
  }
}

export async function invalidateHealthDayCache(
  kv: KVNamespace | undefined,
  userId: string,
  date: string,
): Promise<void> {
  if (!kv) return;
  try {
    await kv.delete(healthDayCacheKey(userId, date));
  } catch (error) {
    console.warn("Failed to invalidate health day cache", error);
  }
}
