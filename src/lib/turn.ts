const TURN_HOST = "turn.ebichu.cc";
const TURN_PORT = 3478;

export const TURN_CREDENTIALS_TTL_SECONDS = 4 * 60 * 60;

export interface TurnIceServer {
  urls: string[];
  username: string;
  credential: string;
}

export interface TurnCredentials {
  username: string;
  credential: string;
  ttl: number;
  expiresAt: number;
  iceServers: TurnIceServer[];
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/**
 * Generates short-lived coturn REST API credentials.
 *
 * username   = expiration_timestamp:user_id
 * credential = Base64(HMAC-SHA1(shared_secret, username))
 */
export async function createTurnCredentials(
  secret: string,
  userId: string,
  ttlSeconds: number = TURN_CREDENTIALS_TTL_SECONDS,
): Promise<TurnCredentials> {
  const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds;
  const username = `${expiresAt}:${userId}`;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    {
      name: "HMAC",
      hash: "SHA-1",
    },
    false,
    ["sign"],
  );

  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(username),
  );

  const credential = toBase64(new Uint8Array(signature));

  return {
    username,
    credential,
    ttl: ttlSeconds,
    expiresAt,
    iceServers: [
      {
        urls: [
          `turn:${TURN_HOST}:${TURN_PORT}?transport=udp`,
          `turn:${TURN_HOST}:${TURN_PORT}?transport=tcp`,
        ],
        username,
        credential,
      },
    ],
  };
}
