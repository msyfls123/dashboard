import { resolveSessionCookie } from "@ebichu-cc/auth";
import type { ResolvedSessionCookie } from "@ebichu-cc/auth";
import type { AstroCookies } from "astro";
import { env } from "cloudflare:workers";

/**
 * Shared session cookie used by every `*.ebichu.cc` worker. Dev uses
 * `ebichu_session` on the current host; production uses
 * `__Secure-ebichu_session` on `COOKIE_DOMAIN`.
 */
function sessionCookie(): ResolvedSessionCookie {
  return resolveSessionCookie({
    dev: import.meta.env.DEV,
    domain: env.COOKIE_DOMAIN,
  });
}

function attributes(cookie: ResolvedSessionCookie) {
  return {
    path: cookie.path,
    httpOnly: cookie.httpOnly,
    secure: cookie.secure,
    sameSite: cookie.sameSite.toLowerCase() as "lax" | "strict" | "none",
    ...(cookie.domain === undefined ? {} : { domain: cookie.domain }),
  };
}

export function readSessionToken(cookies: AstroCookies): string | undefined {
  return cookies.get(sessionCookie().name)?.value;
}

/**
 * Reads the session token from a raw `Cookie` request header. Used by the
 * Worker entry when handling WebSocket upgrades before Astro middleware runs.
 */
export function readSessionTokenFromCookieHeader(
  cookieHeader: string | null,
): string | undefined {
  if (!cookieHeader) return undefined;
  const name = sessionCookie().name;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    const rawValue = part.slice(separator + 1).trim();
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return rawValue;
    }
  }
  return undefined;
}

export function clearSessionCookie(cookies: AstroCookies): void {
  cookies.delete(sessionCookie().name, attributes(sessionCookie()));
}
