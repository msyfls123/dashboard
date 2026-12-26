import { hashRoomPassword } from "./password";
import { createRoom } from "./store";
import { ROOM_LIMITS, type RoomSummary } from "./types";

export class RoomInputError extends Error {
  readonly code = "BAD_REQUEST";

  constructor(message: string) {
    super(message);
    this.name = "RoomInputError";
  }
}

export interface RoomCreateUser {
  id: string;
  email: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function createRoomForUser(
  db: D1Database,
  user: RoomCreateUser,
  rawInput: unknown,
): Promise<RoomSummary> {
  if (!isRecord(rawInput)) {
    throw new RoomInputError("请求参数格式无效");
  }

  const rawName = rawInput.name;
  const name = typeof rawName === "string" ? rawName.trim() : "";
  if (name.length < ROOM_LIMITS.nameMin || name.length > ROOM_LIMITS.nameMax) {
    throw new RoomInputError(
      `房间名需为 ${ROOM_LIMITS.nameMin}–${ROOM_LIMITS.nameMax} 个字符`,
    );
  }

  const maxParticipants = rawInput.maxParticipants;
  if (
    typeof maxParticipants !== "number" ||
    !Number.isInteger(maxParticipants) ||
    maxParticipants < ROOM_LIMITS.minParticipants ||
    maxParticipants > ROOM_LIMITS.maxParticipants
  ) {
    throw new RoomInputError(
      `容纳人数需为 ${ROOM_LIMITS.minParticipants}–${ROOM_LIMITS.maxParticipants} 人`,
    );
  }

  const rawPassword = rawInput.password;
  if (
    rawPassword !== undefined &&
    rawPassword !== null &&
    typeof rawPassword !== "string"
  ) {
    throw new RoomInputError("房间密码格式无效");
  }
  const password = typeof rawPassword === "string" ? rawPassword : "";
  let hashedPassword: { hash: string; salt: string } | null = null;
  if (password !== "") {
    if (
      password.length < ROOM_LIMITS.passwordMin ||
      password.length > ROOM_LIMITS.passwordMax
    ) {
      throw new RoomInputError(
        `房间密码长度需为 ${ROOM_LIMITS.passwordMin}–${ROOM_LIMITS.passwordMax} 个字符`,
      );
    }
    hashedPassword = await hashRoomPassword(password);
  }

  return await createRoom(db, {
    name,
    maxParticipants,
    passwordHash: hashedPassword?.hash ?? null,
    passwordSalt: hashedPassword?.salt ?? null,
    createdBy: user.id,
    creatorEmail: user.email,
  });
}

export async function initializeCallRoom(
  callRoom: Env["CALL_ROOM"],
  roomId: string,
): Promise<void> {
  try {
    const stub = callRoom.get(callRoom.idFromName(roomId));
    await stub.fetch(
      new Request("https://call-room.internal/internal/init", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ roomId }),
      }),
    );
  } catch (error) {
    console.error("Failed to initialize CallRoom Durable Object", error);
  }
}
