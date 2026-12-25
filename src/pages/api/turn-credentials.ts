import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";

import { createTurnCredentials } from "@/lib/turn";

export const prerender = false;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, private",
};

export const GET: APIRoute = async ({ locals }) => {
  if (!locals.user) {
    return Response.json(
      { error: "Unauthorized" },
      {
        status: 401,
        headers: {
          ...NO_STORE_HEADERS,
          "WWW-Authenticate": "Bearer",
        },
      },
    );
  }

  const secret = env.TURN_SHARED_SECRET;
  if (!secret) {
    console.error("TURN_SHARED_SECRET is not configured");
    return Response.json(
      { error: "TURN credentials are not configured" },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }

  const credentials = await createTurnCredentials(secret, locals.user.id);
  return Response.json(credentials, {
    headers: NO_STORE_HEADERS,
  });
};
