import { defineAction } from "astro:actions";
import { z } from "astro/zod";
import { getAuth } from "../lib/auth";
import { clearSessionCookie, readSessionToken } from "../lib/session";

export const auth = {
  /**
   * Revokes the current session in the shared D1 database and clears the
   * session cookie. Safe to call when no session is present.
   */
  logout: defineAction({
    input: z.object({}),
    handler: async (_input, context) => {
      const token = readSessionToken(context.cookies);
      if (token) {
        try {
          await getAuth().logout(token);
        } catch (error) {
          console.error("Failed to revoke session", error);
        }
      }
      clearSessionCookie(context.cookies);
      return { ok: true };
    },
  }),
};
