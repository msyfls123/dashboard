import { defineMiddleware } from "astro:middleware";
import { getAuth } from "./lib/auth";
import { readSessionToken } from "./lib/session";

/**
 * Resolves the shared `ebichu.cc` session cookie and exposes the signed-in
 * user on `Astro.locals.user`. Runs on every on-demand request; pages that do
 * not need the user simply ignore it.
 */
export const onRequest = defineMiddleware(async (context, next) => {
  const token = readSessionToken(context.cookies);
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
