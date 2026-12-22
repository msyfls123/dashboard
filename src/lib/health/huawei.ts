import {
  HUAWEI_DATA_TYPE_HEART_RATE_DETAIL,
  HUAWEI_DATA_TYPE_STEPS_DETAIL,
  HUAWEI_DATA_TYPE_STEPS_TOTAL,
  HEALTH_GMT8_TIMEZONE,
  HUAWEI_HEALTH_API_BASE,
  HUAWEI_OAUTH_AUTHORIZE_URL,
  HUAWEI_OAUTH_SCOPES,
  HUAWEI_OAUTH_TOKEN_URL,
  toHuaweiDay,
} from "@/consts/health";

export type HuaweiErrorCode =
  | "CONFIG"
  | "AUTH"
  | "API"
  | "NETWORK"
  | "PRIVACY"
  | "NOT_CONNECTED";

export class HuaweiError extends Error {
  constructor(
    message: string,
    readonly code: HuaweiErrorCode = "API",
    readonly status?: number,
  ) {
    super(message);
    this.name = "HuaweiError";
  }
}

export interface HuaweiCredentials {
  clientId: string;
  clientSecret: string;
}

export function getHuaweiCredentials(env: {
  HUAWEI_CLIENT_ID?: string;
  HUAWEI_CLIENT_SECRET?: string;
}): HuaweiCredentials | null {
  const clientId = env.HUAWEI_CLIENT_ID?.trim();
  const clientSecret = env.HUAWEI_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

export function buildHuaweiAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(HUAWEI_OAUTH_AUTHORIZE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("scope", HUAWEI_OAUTH_SCOPES.join(" "));
  url.searchParams.set("state", params.state);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("display", "page");
  return url.toString();
}

export interface HuaweiTokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
  token_type?: string;
  id_token?: string;
}

interface RawHuaweiTokenResponse {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  token_type?: string;
  id_token?: string;
  error?: string | number;
  error_description?: string;
  sub_error?: string | number;
}

function tokenErrorDetail(data: RawHuaweiTokenResponse): string {
  const parts = [data.error_description, data.error, data.sub_error]
    .filter((value) => value !== undefined && value !== null && value !== "")
    .map((value) => String(value));
  return parts.length > 0 ? parts.join(" / ") : "未知错误";
}

async function requestToken(body: URLSearchParams): Promise<HuaweiTokenResponse> {
  let response: Response;
  try {
    response = await fetch(HUAWEI_OAUTH_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
    });
  } catch (error) {
    throw new HuaweiError("无法连接华为授权服务", "NETWORK");
  }

  const data = (await response.json().catch(() => ({}))) as RawHuaweiTokenResponse;
  if (!response.ok || !data.access_token) {
    const detail = tokenErrorDetail(data);
    const isAuthFailure =
      data.error !== undefined ||
      response.status === 400 ||
      response.status === 401 ||
      response.status === 403;
    throw new HuaweiError(
      `华为授权失败：${detail}`,
      isAuthFailure ? "AUTH" : "API",
      response.status,
    );
  }

  if (typeof data.expires_in !== "number") {
    throw new HuaweiError("华为授权返回缺少 expires_in", "API", response.status);
  }

  return {
    access_token: data.access_token,
    expires_in: data.expires_in,
    refresh_token: data.refresh_token,
    scope: data.scope,
    token_type: data.token_type,
    id_token: data.id_token,
  };
}

export function exchangeHuaweiAuthorizationCode(params: {
  code: string;
  redirectUri: string;
  clientId: string;
  clientSecret: string;
}): Promise<HuaweiTokenResponse> {
  return requestToken(
    new URLSearchParams({
      grant_type: "authorization_code",
      code: params.code,
      client_id: params.clientId,
      client_secret: params.clientSecret,
      redirect_uri: params.redirectUri,
    }),
  );
}

export function refreshHuaweiAccessToken(params: {
  refreshToken: string;
  clientId: string;
  clientSecret: string;
}): Promise<HuaweiTokenResponse> {
  return requestToken(
    new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: params.refreshToken,
      client_id: params.clientId,
      client_secret: params.clientSecret,
    }),
  );
}

interface HuaweiValue {
  fieldName?: string;
  integerValue?: number;
  floatValue?: number;
  longValue?: number;
  doubleValue?: number;
}

interface HuaweiSamplePoint {
  dataTypeName?: string;
  startTime?: number;
  endTime?: number;
  value?: HuaweiValue[];
}

interface HuaweiSampleSet {
  samplePoints?: HuaweiSamplePoint[];
}

interface HuaweiGroup {
  startTime?: number;
  endTime?: number;
  sampleSet?: HuaweiSampleSet[];
}

interface HuaweiDailyPolymerizeResponse {
  group?: HuaweiGroup[];
  error?: string | number;
  error_description?: string;
  message?: string;
}

function numericValue(value: HuaweiValue): number | null {
  if (typeof value.integerValue === "number") return value.integerValue;
  if (typeof value.floatValue === "number") return value.floatValue;
  if (typeof value.longValue === "number") return value.longValue;
  if (typeof value.doubleValue === "number") return value.doubleValue;
  return null;
}

async function queryDailyPolymerize(params: {
  accessToken: string;
  clientId: string;
  date: string;
  dataTypes: string[];
}): Promise<HuaweiSamplePoint[]> {
  const body = {
    startDay: toHuaweiDay(params.date),
    endDay: toHuaweiDay(params.date),
    dataTypes: params.dataTypes,
    timeZone: HEALTH_GMT8_TIMEZONE,
  };

  let response: Response;
  try {
    response = await fetch(`${HUAWEI_HEALTH_API_BASE}/sampleSet:dailyPolymerize`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=UTF-8",
        Authorization: `Bearer ${params.accessToken}`,
        "x-client-id": params.clientId,
        "x-caller-trace-id": crypto.randomUUID(),
      },
      body: JSON.stringify(body),
    });
  } catch (error) {
    throw new HuaweiError("无法连接华为健康数据服务", "NETWORK");
  }

  const text = await response.text();
  let data: HuaweiDailyPolymerizeResponse = {};
  if (text) {
    try {
      data = JSON.parse(text) as HuaweiDailyPolymerizeResponse;
    } catch {
      // Keep the raw text for the error message below.
    }
  }

  if (!response.ok) {
    const message =
      data.error_description ?? data.message ?? (text || `HTTP ${response.status}`);
    throw new HuaweiError(
      `华为健康数据请求失败（HTTP ${response.status}）：${message}`,
      response.status === 401 ? "AUTH" : "API",
      response.status,
    );
  }

  if (response.headers.get("x-health-app-privacy") === "2") {
    throw new HuaweiError(
      "尚未在华为运动健康 App 中授权本应用访问健康数据",
      "PRIVACY",
    );
  }

  const points: HuaweiSamplePoint[] = [];
  for (const group of data.group ?? []) {
    for (const sampleSet of group.sampleSet ?? []) {
      points.push(...(sampleSet.samplePoints ?? []));
    }
  }
  return points;
}

export function extractStepsFromPoints(
  points: HuaweiSamplePoint[],
): number | null {
  const totalPoints = points.filter(
    (point) =>
      point.dataTypeName === HUAWEI_DATA_TYPE_STEPS_TOTAL ||
      point.value?.some((value) => value.fieldName === "steps"),
  );
  const source = totalPoints.length > 0 ? totalPoints : points;

  let total = 0;
  let found = false;
  for (const point of source) {
    for (const value of point.value ?? []) {
      if (value.fieldName !== "steps" && value.fieldName !== "steps_delta") {
        continue;
      }
      const amount = numericValue(value);
      if (amount !== null) {
        total += amount;
        found = true;
      }
    }
  }
  return found ? Math.round(total) : null;
}

export interface HeartRateSummary {
  avg: number | null;
  min: number | null;
  max: number | null;
}

export function extractHeartRateFromPoints(
  points: HuaweiSamplePoint[],
): HeartRateSummary | null {
  const averages: number[] = [];
  const minimums: number[] = [];
  const maximums: number[] = [];
  const samples: number[] = [];

  for (const point of points) {
    for (const value of point.value ?? []) {
      const amount = numericValue(value);
      if (amount === null) continue;
      switch (value.fieldName) {
        case "avg":
          averages.push(amount);
          break;
        case "min":
          minimums.push(amount);
          break;
        case "max":
          maximums.push(amount);
          break;
        case "bpm":
        case "last":
          samples.push(amount);
          break;
        default:
          break;
      }
    }
  }

  if (averages.length === 0 && minimums.length === 0 && maximums.length === 0) {
    if (samples.length === 0) return null;
    return {
      avg: roundToOneDecimal(average(samples)),
      min: Math.round(Math.min(...samples)),
      max: Math.round(Math.max(...samples)),
    };
  }

  const avg =
    averages.length > 0
      ? average(averages)
      : samples.length > 0
        ? average(samples)
        : null;
  const minSource = minimums.length > 0 ? minimums : samples;
  const maxSource = maximums.length > 0 ? maximums : samples;

  return {
    avg: avg === null ? null : roundToOneDecimal(avg),
    min: minSource.length > 0 ? Math.round(Math.min(...minSource)) : null,
    max: maxSource.length > 0 ? Math.round(Math.max(...maxSource)) : null,
  };
}

function average(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function roundToOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

export interface HuaweiDailyMetrics {
  date: string;
  steps: number | null;
  heartRateAvg: number | null;
  heartRateMin: number | null;
  heartRateMax: number | null;
  warnings: string[];
}

export async function fetchHuaweiDailyMetrics(params: {
  accessToken: string;
  clientId: string;
  date: string;
}): Promise<HuaweiDailyMetrics> {
  const stepsPoints = await queryDailyPolymerize({
    accessToken: params.accessToken,
    clientId: params.clientId,
    date: params.date,
    dataTypes: [HUAWEI_DATA_TYPE_STEPS_DETAIL],
  });
  const steps = extractStepsFromPoints(stepsPoints);

  let heartRate: HeartRateSummary = { avg: null, min: null, max: null };
  const warnings: string[] = [];
  try {
    const heartRatePoints = await queryDailyPolymerize({
      accessToken: params.accessToken,
      clientId: params.clientId,
      date: params.date,
      dataTypes: [HUAWEI_DATA_TYPE_HEART_RATE_DETAIL],
    });
    const parsed = extractHeartRateFromPoints(heartRatePoints);
    if (parsed) heartRate = parsed;
  } catch (error) {
    if (error instanceof HuaweiError && error.code === "AUTH") {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    warnings.push(`心率数据获取失败：${message}`);
    console.warn("Failed to fetch Huawei heart rate data", error);
  }

  return {
    date: params.date,
    steps,
    heartRateAvg: heartRate.avg,
    heartRateMin: heartRate.min,
    heartRateMax: heartRate.max,
    warnings,
  };
}

export async function cancelHuaweiAuthorization(params: {
  accessToken: string;
  clientId: string;
}): Promise<void> {
  const response = await fetch(
    `${HUAWEI_HEALTH_API_BASE}/consents/${encodeURIComponent(params.clientId)}?deleteData=false`,
    {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json; charset=UTF-8",
        Authorization: `Bearer ${params.accessToken}`,
        "x-client-id": params.clientId,
        "x-caller-trace-id": crypto.randomUUID(),
      },
    },
  );
  if (!response.ok) {
    throw new HuaweiError(
      `取消华为授权失败（HTTP ${response.status}）`,
      response.status === 401 ? "AUTH" : "API",
      response.status,
    );
  }
}
