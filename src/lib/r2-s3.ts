const ALGORITHM = "AWS4-HMAC-SHA256";
const REGION = "auto";
const SERVICE = "s3";
const PAYLOAD_UNSIGNED = "UNSIGNED-PAYLOAD";

const encoder = new TextEncoder();

export interface R2S3Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
}

const encodeRfc3986 = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );

const encodeKey = (key: string) =>
  key.split("/").map(encodeRfc3986).join("/");

const toHex = (buffer: ArrayBuffer) =>
  Array.from(new Uint8Array(buffer))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

const normalizeHeaderValue = (value: string) =>
  value.trim().replace(/\s+/g, " ");

const formatAmzDate = (date: Date) =>
  date.toISOString().replace(/[:-]|\.\d{3}/g, "");

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function canonicalQueryString(query: Array<[string, string]>) {
  return query
    .map(
      ([key, value]) =>
        [encodeRfc3986(key), encodeRfc3986(value)] as const,
    )
    .sort(([aKey, aValue], [bKey, bValue]) => {
      const keyDiff = compare(aKey, bKey);
      return keyDiff === 0 ? compare(aValue, bValue) : keyDiff;
    })
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
}

async function sha256Hex(data: string | Uint8Array | ArrayBuffer) {
  const bytes =
    typeof data === "string"
      ? encoder.encode(data)
      : data instanceof Uint8Array
        ? data
        : new Uint8Array(data);
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return toHex(digest);
}

async function hmacSha256(
  key: ArrayBuffer | Uint8Array | string,
  data: string,
) {
  const rawKey =
    typeof key === "string"
      ? encoder.encode(key)
      : key instanceof Uint8Array
        ? key
        : new Uint8Array(key);
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    rawKey as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(data));
}

async function signingKey(
  secretAccessKey: string,
  dateStamp: string,
): Promise<ArrayBuffer> {
  let key: ArrayBuffer = await hmacSha256(
    `AWS4${secretAccessKey}`,
    dateStamp,
  );
  key = await hmacSha256(key, REGION);
  key = await hmacSha256(key, SERVICE);
  return hmacSha256(key, "aws4_request");
}

function endpointHost(config: R2S3Config) {
  return `${config.accountId}.r2.cloudflarestorage.com`;
}

function canonicalUri(config: R2S3Config, key: string) {
  return `/${encodeRfc3986(config.bucket)}/${encodeKey(key)}`;
}

function canonicalHeadersString(headers: Map<string, string>, signedNames: string[]) {
  return `${signedNames
    .map((name) => `${name}:${normalizeHeaderValue(headers.get(name) ?? "")}`)
    .join("\n")}\n`;
}

function signedHeadersMap(
  host: string,
  headers: Record<string, string>,
): Map<string, string> {
  const map = new Map<string, string>([["host", host]]);
  for (const [name, value] of Object.entries(headers)) {
    map.set(name.toLowerCase(), normalizeHeaderValue(value));
  }
  return map;
}

export async function presignR2Put(
  config: R2S3Config,
  input: {
    key: string;
    expiresIn?: number;
    headers?: Record<string, string>;
    query?: Array<[string, string]>;
  },
) {
  const now = new Date();
  const amzDate = formatAmzDate(now);
  const dateStamp = amzDate.slice(0, 8);
  const expiresIn = input.expiresIn ?? 300;
  const host = endpointHost(config);
  const uri = canonicalUri(config, input.key);
  const headers = signedHeadersMap(host, input.headers ?? {});
  const signedNames = Array.from(headers.keys()).sort(compare);
  const credentialScope = `${dateStamp}/${REGION}/${SERVICE}/aws4_request`;
  const query: Array<[string, string]> = [
    ...(input.query ?? []),
    ["X-Amz-Algorithm", ALGORITHM],
    ["X-Amz-Credential", `${config.accessKeyId}/${credentialScope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(expiresIn)],
    ["X-Amz-SignedHeaders", signedNames.join(";")],
  ];
  const canonicalQuery = canonicalQueryString(query);
  const canonicalRequest = [
    "PUT",
    uri,
    canonicalQuery,
    canonicalHeadersString(headers, signedNames),
    signedNames.join(";"),
    PAYLOAD_UNSIGNED,
  ].join("\n");
  const stringToSign = [
    ALGORITHM,
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join("\n");
  const signature = toHex(
    await hmacSha256(
      await signingKey(config.secretAccessKey, dateStamp),
      stringToSign,
    ),
  );
  const responseHeaders: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    responseHeaders[name] = normalizeHeaderValue(value);
  }

  return {
    url: `https://${host}${uri}?${canonicalQuery}&X-Amz-Signature=${signature}`,
    headers: responseHeaders,
    expiresAt: now.getTime() + expiresIn * 1000,
  };
}

export async function signedR2Fetch(
  config: R2S3Config,
  input: {
    method: "GET" | "HEAD" | "POST" | "PUT" | "DELETE";
    key: string;
    query?: Array<[string, string]>;
    body?: string;
    headers?: Record<string, string>;
  },
): Promise<Response> {
  const now = new Date();
  const amzDate = formatAmzDate(now);
  const dateStamp = amzDate.slice(0, 8);
  const host = endpointHost(config);
  const uri = canonicalUri(config, input.key);
  const payloadHash = await sha256Hex(input.body ?? "");
  const headers = signedHeadersMap(host, input.headers ?? {});
  headers.set("x-amz-date", amzDate);
  headers.set("x-amz-content-sha256", payloadHash);
  const signedNames = Array.from(headers.keys()).sort(compare);
  const credentialScope = `${dateStamp}/${REGION}/${SERVICE}/aws4_request`;
  const canonicalQuery = canonicalQueryString(input.query ?? []);
  const canonicalRequest = [
    input.method,
    uri,
    canonicalQuery,
    canonicalHeadersString(headers, signedNames),
    signedNames.join(";"),
    payloadHash,
  ].join("\n");
  const stringToSign = [
    ALGORITHM,
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join("\n");
  const signature = toHex(
    await hmacSha256(
      await signingKey(config.secretAccessKey, dateStamp),
      stringToSign,
    ),
  );
  const requestHeaders: Record<string, string> = {
    "x-amz-date": amzDate,
    "x-amz-content-sha256": payloadHash,
    Authorization: `${ALGORITHM} Credential=${config.accessKeyId}/${credentialScope}, SignedHeaders=${signedNames.join(";")}, Signature=${signature}`,
  };
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    requestHeaders[name] = normalizeHeaderValue(value);
  }
  const url = `https://${host}${uri}${canonicalQuery ? `?${canonicalQuery}` : ""}`;

  return fetch(url, {
    method: input.method,
    headers: requestHeaders,
    body: input.body,
  });
}

export function xmlTag(text: string, tag: string): string | null {
  const match = text.match(new RegExp(`<${tag}>([^<]*)</${tag}>`));
  return match ? match[1] : null;
}
