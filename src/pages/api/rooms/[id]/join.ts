import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";

import { verifyRoomPassword } from "@/lib/room/password";
import {
  getActiveRoomParticipant,
  getRoomRecord,
} from "@/lib/room/store";
import type {
  RoomJoinError,
  RoomJoinResponse,
} from "@/lib/room/types";

export const prerender = false;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, private",
};

function errorResponse(
  status: number,
  code: string,
  error: string,
  extraHeaders: Record<string, string> = {},
) {
  const body: RoomJoinError = { code, error };
  return Response.json(body, {
    status,
    headers: { ...NO_STORE_HEADERS, ...extraHeaders },
  });
}

export const POST: APIRoute = async ({ params, locals, request }) => {
  const user = locals.user;
  if (!user) {
    return errorResponse(401, "UNAUTHORIZED", "请先登录", {
      "WWW-Authenticate": "Bearer",
    });
  }

  const roomId = params.id;
  if (!roomId) {
    return errorResponse(400, "BAD_REQUEST", "缺少房间 ID");
  }

  let password: string | undefined;
  try {
    const body = (await request.json()) as { password?: unknown } | null;
    if (body && typeof body.password === "string") {
      password = body.password;
    }
  } catch {
    // An empty or non-JSON body is treated as no password.
  }

  const record = await getRoomRecord(env.ROOM_DB, roomId);
  if (!record) {
    return errorResponse(404, "ROOM_NOT_FOUND", "房间不存在");
  }
  if (record.status !== "active") {
    return errorResponse(409, "ROOM_CLOSED", "房间已关闭");
  }

  const activeParticipant = await getActiveRoomParticipant(
    env.ROOM_DB,
    roomId,
    user.id,
  );

  if (!activeParticipant && record.passwordHash) {
    if (!password) {
      return errorResponse(403, "PASSWORD_REQUIRED", "请输入房间密码");
    }
    const valid = await verifyRoomPassword(
      password,
      record.passwordHash,
      record.passwordSalt,
    );
    if (!valid) {
      return errorResponse(403, "INVALID_PASSWORD", "房间密码不正确");
    }
  }

  type JoinResult =
    | (RoomJoinResponse & { ok: true; reused: boolean })
    | {
        ok: false;
        reason: "ROOM_NOT_FOUND" | "ROOM_CLOSED" | "ROOM_FULL";
      };

  let result: JoinResult;
  try {
    const stub = env.CALL_ROOM.get(env.CALL_ROOM.idFromName(roomId));
    const response = await stub.fetch(
      new Request("https://call-room.internal/internal/join", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          roomId,
          userId: user.id,
          email: user.email,
        }),
      }),
    );
    result = (await response.json()) as JoinResult;
  } catch (error) {
    console.error("Failed to join CallRoom Durable Object", error);
    return errorResponse(500, "INTERNAL_ERROR", "加入房间失败，请稍后重试");
  }

  if (!result.ok) {
    switch (result.reason) {
      case "ROOM_NOT_FOUND":
        return errorResponse(404, result.reason, "房间不存在");
      case "ROOM_CLOSED":
        return errorResponse(409, result.reason, "房间已关闭");
      case "ROOM_FULL":
        return errorResponse(409, result.reason, "房间人数已满");
    }
  }

  return Response.json(
    {
      room: result.room,
      participant: result.participant,
      participants: result.participants,
    },
    { headers: NO_STORE_HEADERS },
  );
};
