import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";

import {
  createRoomForUser,
  initializeCallRoom,
  RoomInputError,
} from "@/lib/room/service";
import { listActiveRooms } from "@/lib/room/store";
import type { RoomJoinError } from "@/lib/room/types";

export const prerender = false;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, private",
};

function errorResponse(status: number, code: string, error: string) {
  const body: RoomJoinError = { code, error };
  return Response.json(body, {
    status,
    headers: NO_STORE_HEADERS,
  });
}

export const GET: APIRoute = async ({ locals }) => {
  if (!locals.user) {
    return errorResponse(401, "UNAUTHORIZED", "请先登录");
  }
  const rooms = await listActiveRooms(env.ROOM_DB);
  return Response.json({ rooms }, { headers: NO_STORE_HEADERS });
};

export const POST: APIRoute = async ({ locals, request }) => {
  if (!locals.user) {
    return errorResponse(401, "UNAUTHORIZED", "请先登录");
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse(400, "BAD_REQUEST", "请求体格式无效");
  }

  try {
    const room = await createRoomForUser(
      env.ROOM_DB,
      { id: locals.user.id, email: locals.user.email },
      body,
    );
    await initializeCallRoom(env.CALL_ROOM, room.id);
    return Response.json({ room }, { status: 201, headers: NO_STORE_HEADERS });
  } catch (error) {
    if (error instanceof RoomInputError) {
      return errorResponse(400, error.code, error.message);
    }
    console.error("Failed to create room via HTTP API", error);
    return errorResponse(500, "INTERNAL_ERROR", "创建房间失败，请稍后重试");
  }
};
