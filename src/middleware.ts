import { env } from "cloudflare:workers";
import { defineMiddleware } from "astro:middleware";
import { bearerToken } from "@ebichu-cc/auth";
import { getAuth } from "./lib/auth";
import { readSessionToken } from "./lib/session";

/**
 * Resolves the signed-in user from the shared `ebichu.cc` session cookie or an
 * `Authorization: Bearer <token>` header and exposes it on `Astro.locals.user`.
 * The bearer token takes precedence when both are present.
 */
export const onRequest = defineMiddleware(async (context, next) => {
  const versionId = env.CF_VERSION_METADATA?.id?.trim();
  context.locals.versionId =
    !versionId || versionId === "local" || import.meta.env.DEV
      ? "local"
      : versionId;

  const headerToken = bearerToken(
    context.request.headers.get("authorization"),
  );
  const token = headerToken ?? readSessionToken(context.cookies);
  if (token) {
    try {
      const verified = await getAuth().verify(token);
      if (verified) {
        context.locals.user = verified.user;
      }
    } catch (error) {
      console.error("Failed to verify session", error);
    }
  }
  return next();
});
