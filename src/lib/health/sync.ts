import {
  getGmt8DateString,
  getGmt8DayRangeUtc,
  getRecentGmt8Dates,
  HEALTH_EXERCISE_TYPES,
  HUAWEI_PROVIDER,
  type HealthExerciseMetricType,
  type HealthExerciseType,
  type HealthGender,
} from "@/consts/health";
import {
  cancelHuaweiAuthorization,
  fetchHuaweiDailyMetrics,
  getHuaweiCredentials,
  HuaweiError,
  refreshHuaweiAccessToken,
  type HuaweiTokenResponse,
} from "./huawei";

export type HealthSyncTrigger = "manual" | "schedule";

export interface HealthEnv {
  HEALTH_DB: D1Database;
  HUAWEI_CLIENT_ID?: string;
  HUAWEI_CLIENT_SECRET?: string;
}

export interface HuaweiConnectionRow {
  user_id: string;
  provider: string;
  access_token: string;
  refresh_token: string | null;
  expires_at: number;
  scope: string | null;
  status: string;
  connected_at: string;
  updated_at: string;
}

export interface HealthDailyMetricRow {
  date: string;
  steps: number | null;
  manual_steps: number | null;
  heart_rate_avg: number | null;
  heart_rate_min: number | null;
  heart_rate_max: number | null;
  synced_at: string;
}

export interface HealthProfileRow {
  height_cm: number;
  weight_kg: number;
  gender: string | null;
  birth_year: number | null;
  updated_at: string;
}

export interface HealthProfile {
  heightCm: number;
  weightKg: number;
  gender: HealthGender | null;
  birthYear: number | null;
  updatedAt: string;
}

export type StepsSource = "huawei" | "manual";

export interface HealthExerciseRecordRow {
  id: string;
  type: string;
  metric_type: string;
  amount: number;
  recorded_at: string;
  created_at: string;
  updated_at: string;
}

export interface HealthExerciseRecord {
  id: string;
  type: HealthExerciseType;
  metricType: HealthExerciseMetricType;
  amount: number;
  recordedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface ManualStepsResult {
  date: string;
  manualSteps: number | null;
  effectiveSteps: number | null;
  stepsSource: StepsSource | null;
}

export interface HealthSyncLogRow {
  trigger: string;
  status: string;
  message: string | null;
  synced_at: string;
}

export interface HealthDaySummary {
  date: string;
  effectiveSteps: number | null;
  stepsSource: StepsSource | null;
  exercises: HealthExerciseRecord[];
}

export interface HealthOverview {
  provider: typeof HUAWEI_PROVIDER;
  configured: boolean;
  today: string;
  connection: {
    status: "connected" | "invalid";
    connectedAt: string;
    updatedAt: string;
    expiresAt: number;
    scope: string | null;
  } | null;
  profile: HealthProfile | null;
  metrics: {
    date: string;
    steps: number | null;
    manualSteps: number | null;
    effectiveSteps: number | null;
    stepsSource: StepsSource | null;
    heartRateAvg: number | null;
    heartRateMin: number | null;
    heartRateMax: number | null;
    syncedAt: string;
  } | null;
  lastSync: {
    trigger: string;
    status: string;
    message: string | null;
    syncedAt: string;
  } | null;
  exercises: HealthExerciseRecord[];
  recentDays: HealthDaySummary[];
}

export interface HealthSyncResult {
  ok: boolean;
  date: string;
  trigger: HealthSyncTrigger;
  steps: number | null;
  heartRateAvg: number | null;
  heartRateMin: number | null;
  heartRateMax: number | null;
  syncedAt: string;
  message: string;
  requiresReauth: boolean;
}

export async function getHuaweiConnection(
  db: D1Database,
  userId: string,
): Promise<HuaweiConnectionRow | null> {
  return await db
    .prepare(
      "SELECT * FROM health_connections WHERE user_id = ? AND provider = ?",
    )
    .bind(userId, HUAWEI_PROVIDER)
    .first<HuaweiConnectionRow>();
}

export async function saveHuaweiConnection(params: {
  db: D1Database;
  userId: string;
  token: HuaweiTokenResponse;
  now?: Date;
}): Promise<void> {
  const now = params.now ?? new Date();
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const expiresAt = nowSeconds + (params.token.expires_in ?? 3600);
  const iso = now.toISOString();
  const scope = params.token.scope ?? null;
  const refreshToken = params.token.refresh_token ?? null;

  await params.db
    .prepare(
      `INSERT INTO health_connections (
        user_id, provider, access_token, refresh_token, expires_at, scope, status, connected_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        provider = excluded.provider,
        access_token = excluded.access_token,
        refresh_token = COALESCE(excluded.refresh_token, health_connections.refresh_token),
        expires_at = excluded.expires_at,
        scope = COALESCE(excluded.scope, health_connections.scope),
        status = 'active',
        updated_at = excluded.updated_at`,
    )
    .bind(
      params.userId,
      HUAWEI_PROVIDER,
      params.token.access_token,
      refreshToken,
      expiresAt,
      scope,
      iso,
      iso,
    )
    .run();
}

async function markConnectionInvalid(
  db: D1Database,
  userId: string,
): Promise<void> {
  await db
    .prepare(
      `UPDATE health_connections
       SET status = 'invalid', updated_at = ?
       WHERE user_id = ? AND provider = ?`,
    )
    .bind(new Date().toISOString(), userId, HUAWEI_PROVIDER)
    .run();
}

async function deleteConnection(db: D1Database, userId: string): Promise<void> {
  await db
    .prepare("DELETE FROM health_connections WHERE user_id = ? AND provider = ?")
    .bind(userId, HUAWEI_PROVIDER)
    .run();
}

async function ensureFreshHuaweiConnection(
  env: HealthEnv,
  connection: HuaweiConnectionRow,
): Promise<HuaweiConnectionRow> {
  if (connection.status !== "active") {
    throw new HuaweiError("华为授权已失效，请重新连接华为运动健康", "AUTH");
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (connection.expires_at > nowSeconds + 60) {
    return connection;
  }

  if (!connection.refresh_token) {
    await markConnectionInvalid(env.HEALTH_DB, connection.user_id);
    throw new HuaweiError("华为授权已失效，请重新连接华为运动健康", "AUTH");
  }

  const credentials = getHuaweiCredentials(env);
  if (!credentials) {
    throw new HuaweiError(
      "未配置华为运动健康授权参数（HUAWEI_CLIENT_ID / HUAWEI_CLIENT_SECRET）",
      "CONFIG",
    );
  }

  try {
    const token = await refreshHuaweiAccessToken({
      refreshToken: connection.refresh_token,
      clientId: credentials.clientId,
      clientSecret: credentials.clientSecret,
    });
    const now = new Date();
    const expiresAt = Math.floor(now.getTime() / 1000) + token.expires_in;
    const updatedAt = now.toISOString();
    const refreshToken = token.refresh_token ?? connection.refresh_token;
    const scope = token.scope ?? connection.scope;

    await env.HEALTH_DB
      .prepare(
        `UPDATE health_connections
         SET access_token = ?, refresh_token = ?, expires_at = ?, scope = ?, status = 'active', updated_at = ?
         WHERE user_id = ? AND provider = ?`,
      )
      .bind(
        token.access_token,
        refreshToken,
        expiresAt,
        scope,
        updatedAt,
        connection.user_id,
        HUAWEI_PROVIDER,
      )
      .run();

    return {
      ...connection,
      access_token: token.access_token,
      refresh_token: refreshToken,
      expires_at: expiresAt,
      scope,
      status: "active",
      updated_at: updatedAt,
    };
  } catch (error) {
    if (error instanceof HuaweiError && error.code === "AUTH") {
      await markConnectionInvalid(env.HEALTH_DB, connection.user_id);
    }
    throw error;
  }
}

async function upsertDailyMetrics(
  db: D1Database,
  params: {
    userId: string;
    date: string;
    steps: number | null;
    heartRateAvg: number | null;
    heartRateMin: number | null;
    heartRateMax: number | null;
    syncedAt: string;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO health_daily_metrics (
        user_id, date, steps, heart_rate_avg, heart_rate_min, heart_rate_max, synced_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, date) DO UPDATE SET
        steps = COALESCE(excluded.steps, health_daily_metrics.steps),
        heart_rate_avg = COALESCE(excluded.heart_rate_avg, health_daily_metrics.heart_rate_avg),
        heart_rate_min = COALESCE(excluded.heart_rate_min, health_daily_metrics.heart_rate_min),
        heart_rate_max = COALESCE(excluded.heart_rate_max, health_daily_metrics.heart_rate_max),
        synced_at = excluded.synced_at`,
    )
    .bind(
      params.userId,
      params.date,
      params.steps,
      params.heartRateAvg,
      params.heartRateMin,
      params.heartRateMax,
      params.syncedAt,
    )
    .run();
}

async function insertSyncLog(
  db: D1Database,
  params: {
    userId: string;
    trigger: HealthSyncTrigger;
    status: "success" | "failed";
    message: string;
    syncedAt: string;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO health_sync_logs (id, user_id, trigger, status, message, synced_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      params.userId,
      params.trigger,
      params.status,
      params.message,
      params.syncedAt,
    )
    .run();
}

function formatHeartRate(
  avg: number | null,
  min: number | null,
  max: number | null,
): string | null {
  if (avg === null && min === null && max === null) return null;
  const parts: string[] = [];
  if (avg !== null) parts.push(`均 ${avg}`);
  if (min !== null) parts.push(`最低 ${min}`);
  if (max !== null) parts.push(`最高 ${max}`);
  return `心率：${parts.join(" / ")}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function syncHuaweiForUser(
  env: HealthEnv,
  userId: string,
  trigger: HealthSyncTrigger,
  date: string = getGmt8DateString(),
): Promise<HealthSyncResult> {
  const syncedAt = new Date().toISOString();
  let connection = await getHuaweiConnection(env.HEALTH_DB, userId);

  try {
    if (!connection) {
      throw new HuaweiError("尚未连接华为运动健康", "NOT_CONNECTED");
    }

    connection = await ensureFreshHuaweiConnection(env, connection);

    const credentials = getHuaweiCredentials(env);
    if (!credentials) {
      throw new HuaweiError(
        "未配置华为运动健康授权参数（HUAWEI_CLIENT_ID / HUAWEI_CLIENT_SECRET）",
        "CONFIG",
      );
    }

    const metrics = await fetchHuaweiDailyMetrics({
      accessToken: connection.access_token,
      clientId: credentials.clientId,
      date,
    });

    const completedAt = new Date().toISOString();
    await upsertDailyMetrics(env.HEALTH_DB, {
      userId,
      date,
      steps: metrics.steps,
      heartRateAvg: metrics.heartRateAvg,
      heartRateMin: metrics.heartRateMin,
      heartRateMax: metrics.heartRateMax,
      syncedAt: completedAt,
    });

    const messageParts = [
      metrics.steps === null ? "步数：暂无数据" : `步数：${metrics.steps}`,
    ];
    const heartRateText = formatHeartRate(
      metrics.heartRateAvg,
      metrics.heartRateMin,
      metrics.heartRateMax,
    );
    messageParts.push(heartRateText ?? "心率：暂无数据");
    messageParts.push(...metrics.warnings);
    const message = messageParts.join("；");

    await insertSyncLog(env.HEALTH_DB, {
      userId,
      trigger,
      status: "success",
      message,
      syncedAt: completedAt,
    });

    return {
      ok: true,
      date,
      trigger,
      steps: metrics.steps,
      heartRateAvg: metrics.heartRateAvg,
      heartRateMin: metrics.heartRateMin,
      heartRateMax: metrics.heartRateMax,
      syncedAt: completedAt,
      message,
      requiresReauth: false,
    };
  } catch (error) {
    const requiresReauth = error instanceof HuaweiError && error.code === "AUTH";
    if (requiresReauth && connection) {
      await markConnectionInvalid(env.HEALTH_DB, userId).catch((markError) => {
        console.error("Failed to mark Huawei connection invalid", markError);
      });
    }

    const message = errorMessage(error);
    console.error(`Huawei sync failed for user ${userId} (${trigger})`, error);
    await insertSyncLog(env.HEALTH_DB, {
      userId,
      trigger,
      status: "failed",
      message,
      syncedAt,
    }).catch((logError) => {
      console.error("Failed to write Huawei sync log", logError);
    });

    return {
      ok: false,
      date,
      trigger,
      steps: null,
      heartRateAvg: null,
      heartRateMin: null,
      heartRateMax: null,
      syncedAt,
      message,
      requiresReauth,
    };
  }
}

export async function syncAllHuaweiUsers(
  env: HealthEnv,
): Promise<HealthSyncResult[]> {
  const { results } = await env.HEALTH_DB
    .prepare(
      "SELECT user_id FROM health_connections WHERE provider = ? AND status = 'active'",
    )
    .bind(HUAWEI_PROVIDER)
    .all<{ user_id: string }>();

  const syncResults: HealthSyncResult[] = [];
  for (const row of results ?? []) {
    const result = await syncHuaweiForUser(env, row.user_id, "schedule");
    syncResults.push(result);
  }
  return syncResults;
}

export async function disconnectHuaweiForUser(
  env: HealthEnv,
  userId: string,
): Promise<void> {
  const connection = await getHuaweiConnection(env.HEALTH_DB, userId);
  const credentials = getHuaweiCredentials(env);
  if (connection && credentials) {
    try {
      const fresh = await ensureFreshHuaweiConnection(env, connection);
      await cancelHuaweiAuthorization({
        accessToken: fresh.access_token,
        clientId: credentials.clientId,
      });
    } catch (error) {
      console.warn("Failed to revoke Huawei authorization remotely", error);
    }
  }
  await deleteConnection(env.HEALTH_DB, userId);
}

async function getDailyMetricRow(
  db: D1Database,
  userId: string,
  date: string,
): Promise<HealthDailyMetricRow | null> {
  return await db
    .prepare(
      `SELECT date, steps, manual_steps, heart_rate_avg, heart_rate_min, heart_rate_max, synced_at
       FROM health_daily_metrics
       WHERE user_id = ? AND date = ?`,
    )
    .bind(userId, date)
    .first<HealthDailyMetricRow>();
}

async function getDailyMetricRowsForRange(
  db: D1Database,
  userId: string,
  startDate: string,
  endDate: string,
): Promise<HealthDailyMetricRow[]> {
  const { results } = await db
    .prepare(
      `SELECT date, steps, manual_steps, heart_rate_avg, heart_rate_min, heart_rate_max, synced_at
       FROM health_daily_metrics
       WHERE user_id = ? AND date >= ? AND date <= ?
       ORDER BY date ASC`,
    )
    .bind(userId, startDate, endDate)
    .all<HealthDailyMetricRow>();
  return results ?? [];
}

async function getExerciseRecordsForRange(
  db: D1Database,
  userId: string,
  startIso: string,
  endIso: string,
): Promise<HealthExerciseRecord[]> {
  const { results } = await db
    .prepare(
      `SELECT id, type, metric_type, amount, recorded_at, created_at, updated_at
       FROM health_exercise_records
       WHERE user_id = ? AND recorded_at >= ? AND recorded_at < ?
       ORDER BY recorded_at ASC, created_at ASC`,
    )
    .bind(userId, startIso, endIso)
    .all<HealthExerciseRecordRow>();
  return (results ?? []).map(toExerciseRecord);
}

function resolveEffectiveSteps(metrics: HealthDailyMetricRow | null): {
  manualSteps: number | null;
  effectiveSteps: number | null;
  stepsSource: StepsSource | null;
} {
  const huaweiSteps = metrics?.steps ?? null;
  const manualSteps = metrics?.manual_steps ?? null;
  if (huaweiSteps !== null) {
    return {
      manualSteps,
      effectiveSteps: huaweiSteps,
      stepsSource: "huawei",
    };
  }
  if (manualSteps !== null) {
    return {
      manualSteps,
      effectiveSteps: manualSteps,
      stepsSource: "manual",
    };
  }
  return { manualSteps: null, effectiveSteps: null, stepsSource: null };
}

export async function getHealthProfile(
  db: D1Database,
  userId: string,
): Promise<HealthProfile | null> {
  const row = await db
    .prepare(
      `SELECT height_cm, weight_kg, gender, birth_year, updated_at
       FROM health_profiles
       WHERE user_id = ?`, 
    )
    .bind(userId)
    .first<HealthProfileRow>();
  return row
    ? {
        heightCm: row.height_cm,
        weightKg: row.weight_kg,
        gender:
          row.gender === "male" || row.gender === "female"
            ? row.gender
            : null,
        birthYear: row.birth_year ?? null,
        updatedAt: row.updated_at,
      }
    : null;
}

export async function saveHealthProfile(
  env: HealthEnv,
  userId: string,
  input: {
    heightCm: number;
    weightKg: number;
    gender: HealthGender;
    birthYear: number;
  },
): Promise<HealthProfile> {
  const updatedAt = new Date().toISOString();
  await env.HEALTH_DB
    .prepare(
      `INSERT INTO health_profiles (user_id, height_cm, weight_kg, gender, birth_year, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         height_cm = excluded.height_cm,
         weight_kg = excluded.weight_kg,
         gender = excluded.gender,
         birth_year = excluded.birth_year,
         updated_at = excluded.updated_at`,
    )
    .bind(
      userId,
      input.heightCm,
      input.weightKg,
      input.gender,
      input.birthYear,
      updatedAt,
    )
    .run();
  return {
    heightCm: input.heightCm,
    weightKg: input.weightKg,
    gender: input.gender,
    birthYear: input.birthYear,
    updatedAt,
  };
}

export async function saveManualSteps(
  env: HealthEnv,
  userId: string,
  steps: number | null,
  date: string = getGmt8DateString(),
): Promise<ManualStepsResult> {
  const updatedAt = new Date().toISOString();
  await env.HEALTH_DB
    .prepare(
      `INSERT INTO health_daily_metrics (user_id, date, manual_steps, synced_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, date) DO UPDATE SET
         manual_steps = excluded.manual_steps`,
    )
    .bind(userId, date, steps, updatedAt)
    .run();

  const metrics = await getDailyMetricRow(env.HEALTH_DB, userId, date);
  const resolved = resolveEffectiveSteps(metrics);
  return {
    date,
    ...resolved,
  };
}

function toExerciseRecord(row: HealthExerciseRecordRow): HealthExerciseRecord {
  const type = row.type as HealthExerciseType;
  const config = HEALTH_EXERCISE_TYPES[type];
  return {
    id: row.id,
    type,
    metricType: config?.metricType ?? (row.metric_type as HealthExerciseMetricType),
    amount: row.amount,
    recordedAt: row.recorded_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function getExerciseRecordsForDate(
  db: D1Database,
  userId: string,
  date: string,
): Promise<HealthExerciseRecord[]> {
  const { startIso, endIso } = getGmt8DayRangeUtc(date);
  const { results } = await db
    .prepare(
      `SELECT id, type, metric_type, amount, recorded_at, created_at, updated_at
       FROM health_exercise_records
       WHERE user_id = ? AND recorded_at >= ? AND recorded_at < ?
       ORDER BY recorded_at ASC, created_at ASC`,
    )
    .bind(userId, startIso, endIso)
    .all<HealthExerciseRecordRow>();
  return (results ?? []).map(toExerciseRecord);
}

export async function getExerciseRecord(
  db: D1Database,
  userId: string,
  id: string,
): Promise<HealthExerciseRecord | null> {
  const row = await db
    .prepare(
      `SELECT id, type, metric_type, amount, recorded_at, created_at, updated_at
       FROM health_exercise_records
       WHERE id = ? AND user_id = ?`,
    )
    .bind(id, userId)
    .first<HealthExerciseRecordRow>();
  return row ? toExerciseRecord(row) : null;
}

export async function addExerciseRecord(
  env: HealthEnv,
  userId: string,
  input: {
    type: HealthExerciseType;
    amount: number;
    recordedAt?: string;
  },
): Promise<HealthExerciseRecord> {
  const now = new Date().toISOString();
  const recordedAt = input.recordedAt ?? now;
  const id = crypto.randomUUID();
  const config = HEALTH_EXERCISE_TYPES[input.type];

  await env.HEALTH_DB
    .prepare(
      `INSERT INTO health_exercise_records (
        id, user_id, type, metric_type, amount, recorded_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      userId,
      input.type,
      config.metricType,
      input.amount,
      recordedAt,
      now,
      now,
    )
    .run();

  return {
    id,
    type: input.type,
    metricType: config.metricType,
    amount: input.amount,
    recordedAt,
    createdAt: now,
    updatedAt: now,
  };
}

export async function updateExerciseRecord(
  env: HealthEnv,
  userId: string,
  id: string,
  amount: number,
): Promise<HealthExerciseRecord | null> {
  const updatedAt = new Date().toISOString();
  const result = await env.HEALTH_DB
    .prepare(
      `UPDATE health_exercise_records
       SET amount = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    )
    .bind(amount, updatedAt, id, userId)
    .run();

  if (!result.meta.changes) return null;
  return await getExerciseRecord(env.HEALTH_DB, userId, id);
}

export async function deleteExerciseRecord(
  env: HealthEnv,
  userId: string,
  id: string,
): Promise<void> {
  await env.HEALTH_DB
    .prepare("DELETE FROM health_exercise_records WHERE id = ? AND user_id = ?")
    .bind(id, userId)
    .run();
}

export async function getHealthOverview(
  env: HealthEnv,
  userId: string,
): Promise<HealthOverview> {
  const today = getGmt8DateString();
  const recentDates = getRecentGmt8Dates(7);
  const rangeStartIso = getGmt8DayRangeUtc(recentDates[0]).startIso;
  const rangeEndIso = getGmt8DayRangeUtc(today).endIso;
  const [connection, profile, metricRows, lastSync, exerciseRows] =
    await Promise.all([
      getHuaweiConnection(env.HEALTH_DB, userId),
      getHealthProfile(env.HEALTH_DB, userId),
      getDailyMetricRowsForRange(
        env.HEALTH_DB,
        userId,
        recentDates[0],
        today,
      ),
      env.HEALTH_DB
        .prepare(
          `SELECT trigger, status, message, synced_at
           FROM health_sync_logs
           WHERE user_id = ?
           ORDER BY synced_at DESC
           LIMIT 1`,
        )
        .bind(userId)
        .first<HealthSyncLogRow>(),
      getExerciseRecordsForRange(
        env.HEALTH_DB,
        userId,
        rangeStartIso,
        rangeEndIso,
      ),
    ]);

  const metricsByDate = new Map(metricRows.map((row) => [row.date, row]));
  const exercisesByDate = new Map<string, HealthExerciseRecord[]>();
  for (const record of exerciseRows) {
    const date = getGmt8DateString(new Date(record.recordedAt));
    const list = exercisesByDate.get(date);
    if (list) {
      list.push(record);
    } else {
      exercisesByDate.set(date, [record]);
    }
  }

  const metrics = metricsByDate.get(today) ?? null;
  const steps = resolveEffectiveSteps(metrics);
  const exercises = exercisesByDate.get(today) ?? [];
  const recentDays = recentDates.map((date) => {
    const dayMetrics = metricsByDate.get(date) ?? null;
    const daySteps = resolveEffectiveSteps(dayMetrics);
    return {
      date,
      effectiveSteps: daySteps.effectiveSteps,
      stepsSource: daySteps.stepsSource,
      exercises: exercisesByDate.get(date) ?? [],
    };
  });

  return {
    provider: HUAWEI_PROVIDER,
    configured: Boolean(getHuaweiCredentials(env)),
    today,
    connection: connection
      ? {
          status: connection.status === "active" ? "connected" : "invalid",
          connectedAt: connection.connected_at,
          updatedAt: connection.updated_at,
          expiresAt: connection.expires_at,
          scope: connection.scope,
        }
      : null,
    profile,
    metrics: metrics
      ? {
          date: metrics.date,
          steps: metrics.steps,
          manualSteps: steps.manualSteps,
          effectiveSteps: steps.effectiveSteps,
          stepsSource: steps.stepsSource,
          heartRateAvg: metrics.heart_rate_avg,
          heartRateMin: metrics.heart_rate_min,
          heartRateMax: metrics.heart_rate_max,
          syncedAt: metrics.synced_at,
        }
      : null,
    lastSync: lastSync
      ? {
          trigger: lastSync.trigger,
          status: lastSync.status,
          message: lastSync.message,
          syncedAt: lastSync.synced_at,
        }
      : null,
    exercises,
    recentDays,
  };
}
