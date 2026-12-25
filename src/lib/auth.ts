import type { Auth, AuthUser } from "@ebichu-cc/auth";
import { bearerToken, createAuth } from "@ebichu-cc/auth";
import {
  createD1SessionRepository,
  createD1UserRepository,
} from "@ebichu-cc/auth/d1";
import { env } from "cloudflare:workers";

import { readSessionTokenFromCookieHeader } from "./session";

/**
 * Builds the auth service around the shared `auth` D1 database.
 *
 * The dashboard never registers or logs users in (that is `login.ebichu.cc`);
 * it only reads the shared session cookie and verifies it against D1.
 */
export function getAuth(): Auth {
  return createAuth({
    users: createD1UserRepository(env.AUTH_DB),
    sessions: createD1SessionRepository(env.AUTH_DB),
  });
}

/**
 * Resolves the signed-in user from a raw Request using the bearer token or
 * shared session cookie. Used by the Worker WebSocket upgrade route.
 */
export async function resolveRequestUser(
  request: Request,
): Promise<AuthUser | null> {
  const headerToken = bearerToken(request.headers.get("authorization"));
  const token =
    headerToken ??
    readSessionTokenFromCookieHeader(request.headers.get("cookie"));
  if (!token) return null;
  try {
    const verified = await getAuth().verify(token);
    return verified?.user ?? null;
  } catch (error) {
    console.error("Failed to verify session for WebSocket", error);
    return null;
  }
}
