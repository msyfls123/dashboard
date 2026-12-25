import { resolveRequestUser } from "@/lib/auth";

const WS_PATH_PATTERN = /^\/api\/rooms\/([^/]+)\/ws\/?$/;

function jsonError(
  status: number,
  error: string,
  extraHeaders: Record<string, string> = {},
): Response {
  return Response.json(
    { error },
    {
      status,
      headers: { "Cache-Control": "no-store, private", ...extraHeaders },
    },
  );
}

/**
 * Handles `GET /api/rooms/:id/ws` before Astro middleware/render so WebSocket
 * upgrade responses pass through untouched. Authentication is verified here
 * and the trusted identity is forwarded to the room's Durable Object.
 */
export async function handleRoomWebSocketRequest(
  request: Request,
  env: Env,
): Promise<Response | null> {
  const url = new URL(request.url);
  const match = WS_PATH_PATTERN.exec(url.pathname);
  if (!match) return null;

  if (request.method !== "GET") {
    return jsonError(405, "Method Not Allowed");
  }
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return jsonError(426, "Expected WebSocket upgrade");
  }

  let roomId: string;
  try {
    roomId = decodeURIComponent(match[1]);
  } catch {
    return jsonError(400, "Invalid room id");
  }
  if (!roomId) return jsonError(400, "Invalid room id");

  const user = await resolveRequestUser(request);
  if (!user) {
    return jsonError(401, "Unauthorized", { "WWW-Authenticate": "Bearer" });
  }

  const stub = env.CALL_ROOM.get(env.CALL_ROOM.idFromName(roomId));
  const headers = new Headers(request.headers);
  headers.set("x-room-id", roomId);
  headers.set("x-room-user-id", user.id);
  headers.set("x-room-user-email", user.email);

  return await stub.fetch(
    new Request("https://call-room.internal/ws", {
      method: "GET",
      headers,
    }),
  );
}
