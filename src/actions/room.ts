import {
  ActionError,
  defineAction,
  type ActionAPIContext,
} from "astro:actions";
import { z } from "astro/zod";
import { env } from "cloudflare:workers";

import { hashRoomPassword } from "@/lib/room/password";
import {
  createRoom,
  getRoomRecord,
  listActiveRooms,
  toRoomSummary,
  updateRoomPassword,
} from "@/lib/room/store";
import { ROOM_LIMITS } from "@/lib/room/types";

function requireUser(context: ActionAPIContext) {
  const user = context.locals.user;
  if (!user) {
    throw new ActionError({
      code: "UNAUTHORIZED",
      message: "请先登录",
    });
  }
  return user;
}

export const room = {
  create: defineAction({
    input: z.object({
      name: z.string().max(200),
      maxParticipants: z.number(),
      password: z.string().max(200).nullable().optional(),
    }),
    handler: async (input, context) => {
      const user = requireUser(context);

      const name = input.name.trim();
      if (
        name.length < ROOM_LIMITS.nameMin ||
        name.length > ROOM_LIMITS.nameMax
      ) {
        throw new ActionError({
          code: "BAD_REQUEST",
          message: `房间名需为 ${ROOM_LIMITS.nameMin}–${ROOM_LIMITS.nameMax} 个字符`,
        });
      }

      if (
        !Number.isInteger(input.maxParticipants) ||
        input.maxParticipants < ROOM_LIMITS.minParticipants ||
        input.maxParticipants > ROOM_LIMITS.maxParticipants
      ) {
        throw new ActionError({
          code: "BAD_REQUEST",
          message: `容纳人数需为 ${ROOM_LIMITS.minParticipants}–${ROOM_LIMITS.maxParticipants} 人`,
        });
      }

      const rawPassword = input.password ?? "";
      let hashedPassword: { hash: string; salt: string } | null = null;
      if (rawPassword !== "") {
        if (
          rawPassword.length < ROOM_LIMITS.passwordMin ||
          rawPassword.length > ROOM_LIMITS.passwordMax
        ) {
          throw new ActionError({
            code: "BAD_REQUEST",
            message: `房间密码长度需为 ${ROOM_LIMITS.passwordMin}–${ROOM_LIMITS.passwordMax} 个字符`,
          });
        }
        hashedPassword = await hashRoomPassword(rawPassword);
      }

      const created = await createRoom(env.ROOM_DB, {
        name,
        maxParticipants: input.maxParticipants,
        passwordHash: hashedPassword?.hash ?? null,
        passwordSalt: hashedPassword?.salt ?? null,
        createdBy: user.id,
        creatorEmail: user.email,
      });

      try {
        const stub = env.CALL_ROOM.get(env.CALL_ROOM.idFromName(created.id));
        await stub.fetch(
          new Request("https://call-room.internal/internal/init", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ roomId: created.id }),
          }),
        );
      } catch (error) {
        console.error("Failed to initialize CallRoom Durable Object", error);
      }

      return { room: created };
    },
  }),

  list: defineAction({
    input: z.object({}),
    handler: async (_input, context) => {
      requireUser(context);
      return { rooms: await listActiveRooms(env.ROOM_DB) };
    },
  }),

  resetPassword: defineAction({
    input: z.object({
      roomId: z.string().min(1),
      password: z.string().max(200).nullable().optional(),
    }),
    handler: async (input, context) => {
      const user = requireUser(context);
      const room = await getRoomRecord(env.ROOM_DB, input.roomId);
      if (!room) {
        throw new ActionError({
          code: "NOT_FOUND",
          message: "房间不存在",
        });
      }
      if (room.status !== "active") {
        throw new ActionError({
          code: "BAD_REQUEST",
          message: "房间已关闭",
        });
      }
      if (room.adminUserId !== user.id) {
        throw new ActionError({
          code: "FORBIDDEN",
          message: "只有管理员可以重置房间密码",
        });
      }

      const rawPassword = input.password ?? "";
      let hashedPassword: { hash: string; salt: string } | null = null;
      if (rawPassword !== "") {
        if (
          rawPassword.length < ROOM_LIMITS.passwordMin ||
          rawPassword.length > ROOM_LIMITS.passwordMax
        ) {
          throw new ActionError({
            code: "BAD_REQUEST",
            message: `房间密码长度需为 ${ROOM_LIMITS.passwordMin}–${ROOM_LIMITS.passwordMax} 个字符`,
          });
        }
        hashedPassword = await hashRoomPassword(rawPassword);
      }

      const updated = await updateRoomPassword(
        env.ROOM_DB,
        input.roomId,
        user.id,
        hashedPassword?.hash ?? null,
        hashedPassword?.salt ?? null,
      );
      if (!updated) {
        throw new ActionError({
          code: "FORBIDDEN",
          message: "只有管理员可以重置房间密码",
        });
      }

      return { room: toRoomSummary(updated) };
    },
  }),
};
