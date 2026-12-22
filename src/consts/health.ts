export const HEALTH_TIMEZONE = "Asia/Shanghai";
export const HEALTH_GMT8_OFFSET_MS = 8 * 60 * 60 * 1000;
export const HEALTH_GMT8_TIMEZONE = "+0800";

export function getGmt8DateString(date: Date = new Date()): string {
  return new Date(date.getTime() + HEALTH_GMT8_OFFSET_MS)
    .toISOString()
    .slice(0, 10);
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

export const HUAWEI_DATA_TYPE_STEPS_DETAIL =
  "com.huawei.continuous.steps.delta";
export const HUAWEI_DATA_TYPE_STEPS_TOTAL =
  "com.huawei.continuous.steps.total";
export const HUAWEI_DATA_TYPE_HEART_RATE_DETAIL =
  "com.huawei.instantaneous.heart_rate";
export const HUAWEI_DATA_TYPE_HEART_RATE_STATS =
  "com.huawei.continuous.heart_rate.statistics";
