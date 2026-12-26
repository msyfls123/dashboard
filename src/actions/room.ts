import {
  ActionError,
  defineAction,
  type ActionAPIContext,
} from "astro:actions";
import { z } from "astro/zod";
import { env } from "cloudflare:workers";

import { hashRoomPassword } from "@/lib/room/password";
import {
  createRoomForUser,
  initializeCallRoom,
  RoomInputError,
} from "@/lib/room/service";
import {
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

      let created;
      try {
        created = await createRoomForUser(
          env.ROOM_DB,
          { id: user.id, email: user.email },
          input,
        );
      } catch (error) {
        if (error instanceof RoomInputError) {
          throw new ActionError({
            code: "BAD_REQUEST",
            message: error.message,
          });
        }
        throw error;
      }

      await initializeCallRoom(env.CALL_ROOM, created.id);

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
