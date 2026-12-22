export const HEALTH_TIMEZONE = "Asia/Shanghai";
export const HEALTH_GMT8_OFFSET_MS = 8 * 60 * 60 * 1000;
export const HEALTH_GMT8_TIMEZONE = "+0800";

export function getGmt8DateString(date: Date = new Date()): string {
  return new Date(date.getTime() + HEALTH_GMT8_OFFSET_MS)
    .toISOString()
    .slice(0, 10);
}

export function getRecentGmt8Dates(
  days: number = 7,
  now: Date = new Date(),
): string[] {
  const todayStart = new Date(`${getGmt8DateString(now)}T00:00:00+08:00`);
  return Array.from({ length: days }, (_, index) =>
    getGmt8DateString(
      new Date(todayStart.getTime() - (days - 1 - index) * 24 * 60 * 60 * 1000),
    ),
  );
}

export function getGmt8DayRangeUtc(date: string): {
  startIso: string;
  endIso: string;
} {
  const start = new Date(`${date}T00:00:00+08:00`);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return {
    startIso: start.toISOString(),
    endIso: end.toISOString(),
  };
}

export function toHuaweiDay(date: string): string {
  return date.replace(/-/g, "");
}

export const HUAWEI_PROVIDER = "huawei";

export const HUAWEI_OAUTH_AUTHORIZE_URL =
  "https://oauth-login.cloud.huawei.com/oauth2/v3/authorize";
export const HUAWEI_OAUTH_TOKEN_URL =
  "https://oauth-login.cloud.huawei.com/oauth2/v3/token";
export const HUAWEI_HEALTH_API_BASE =
  "https://health-api.cloud.huawei.com/healthkit/v2";

export const HUAWEI_OAUTH_SCOPES = [
  "openid",
  "https://www.huawei.com/healthkit/step.read",
  "https://www.huawei.com/healthkit/heartrate.read",
] as const;

export const HUAWEI_OAUTH_STATE_COOKIE = "health_huawei_oauth_state";
export const HUAWEI_OAUTH_STATE_TTL_SECONDS = 10 * 60;

export const HEALTH_GENDERS = ["male", "female"] as const;
export type HealthGender = (typeof HEALTH_GENDERS)[number];
export const HEALTH_GENDER_LABELS: Record<HealthGender, string> = {
  male: "男",
  female: "女",
};

export const HEALTH_PROFILE_LIMITS = {
  heightCm: { min: 50, max: 250 },
  weightKg: { min: 20, max: 300 },
  birthYear: { min: 1900 },
} as const;

export function getBirthYearMax(now: Date = new Date()): number {
  return now.getFullYear();
}

export function calculateAge(
  birthYear: number,
  now: Date = new Date(),
): number {
  return Math.max(0, now.getFullYear() - birthYear);
}

export const MANUAL_STEPS_MAX = 200000;

export const HEALTH_EXERCISE_TYPE_KEYS = [
  "running",
  "squat",
  "barbell_curl",
  "pushup",
  "crunch",
  "plank",
  "high_knees",
] as const;

export type HealthExerciseType = (typeof HEALTH_EXERCISE_TYPE_KEYS)[number];
export type HealthExerciseMetricType = "duration" | "reps";

export interface HealthExerciseTypeConfig {
  label: string;
  metricType: HealthExerciseMetricType;
  unit: string;
  met: number;
  repsPerMinute?: number;
  extraKcalPerRep?: number;
}

export const HEALTH_EXERCISE_TYPES: Record<
  HealthExerciseType,
  HealthExerciseTypeConfig
> = {
  running: {
    label: "跑步",
    metricType: "duration",
    unit: "秒",
    met: 8.0,
  },
  squat: {
    label: "深蹲",
    metricType: "reps",
    unit: "次",
    met: 5.0,
    repsPerMinute: 20,
  },
  barbell_curl: {
    label: "杠铃弯举",
    metricType: "reps",
    unit: "次",
    met: 3.5,
    repsPerMinute: 15,
    extraKcalPerRep: 0.05,
  },
  pushup: {
    label: "俯卧撑",
    metricType: "reps",
    unit: "次",
    met: 4.0,
    repsPerMinute: 20,
  },
  crunch: {
    label: "卷腹",
    metricType: "reps",
    unit: "次",
    met: 4.0,
    repsPerMinute: 20,
  },
  plank: {
    label: "平板支撑",
    metricType: "duration",
    unit: "秒",
    met: 3.0,
  },
  high_knees: {
    label: "高抬腿",
    metricType: "reps",
    unit: "次",
    met: 5.0,
    repsPerMinute: 40,
  },
};

export const HEALTH_ENERGY_CONSTANTS = {
  targetMet: 4.0,
  targetWeeklyMinutes: 300,
  stepMet: 3.0,
  stepCadencePerMinute: 100,
} as const;

export const HEALTH_EXERCISE_LIMITS = {
  durationMaxSeconds: 24 * 60 * 60,
  repsMax: 10000,
} as const;

export function validateExerciseAmount(
  type: HealthExerciseType,
  amount: number,
): string | null {
  const config = HEALTH_EXERCISE_TYPES[type];
  if (!Number.isFinite(amount) || amount <= 0) {
    return "请输入大于 0 的数值";
  }
  if (!Number.isInteger(amount)) {
    return config.metricType === "reps" ? "次数必须为整数" : "时长必须精确到整数秒";
  }
  if (config.metricType === "reps") {
    if (amount > HEALTH_EXERCISE_LIMITS.repsMax) {
      return `次数不能超过 ${HEALTH_EXERCISE_LIMITS.repsMax}`;
    }
    return null;
  }
  if (amount > HEALTH_EXERCISE_LIMITS.durationMaxSeconds) {
    return "时长不能超过 24 小时";
  }
  return null;
}

export const HUAWEI_DATA_TYPE_STEPS_DETAIL =
  "com.huawei.continuous.steps.delta";
export const HUAWEI_DATA_TYPE_STEPS_TOTAL =
  "com.huawei.continuous.steps.total";
export const HUAWEI_DATA_TYPE_HEART_RATE_DETAIL =
  "com.huawei.instantaneous.heart_rate";
export const HUAWEI_DATA_TYPE_HEART_RATE_STATS =
  "com.huawei.continuous.heart_rate.statistics";
