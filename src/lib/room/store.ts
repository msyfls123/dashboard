import type {
  RoomParticipant,
  RoomRole,
  RoomStatus,
  RoomSummary,
} from "./types";

const ROOM_ID_ALPHABET =
  "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const ROOM_ID_LENGTH = 12;
const ROOM_ID_ATTEMPTS = 5;

interface RoomQueryRow {
  id: string;
  name: string;
  max_participants: number;
  password_hash: string | null;
  password_salt: string | null;
  created_by: string;
  admin_user_id: string;
  status: string;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  participant_count: number;
  creator_email: string | null;
}

interface ParticipantRow {
  room_id: string;
  user_id: string;
  email: string;
  role: string;
  join_order: number;
  joined_at: string;
  left_at: string | null;
}

export interface RoomRecord {
  id: string;
  name: string;
  maxParticipants: number;
  passwordHash: string | null;
  passwordSalt: string | null;
  createdBy: string;
  adminUserId: string;
  status: RoomStatus;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  participantCount: number;
  creatorEmail: string | null;
}

export interface CreateRoomInput {
  name: string;
  maxParticipants: number;
  passwordHash: string | null;
  passwordSalt: string | null;
  createdBy: string;
  creatorEmail: string;
}

export type JoinRoomResult =
  | {
      ok: true;
      room: RoomSummary;
      participant: RoomParticipant;
      participants: RoomParticipant[];
      reused: boolean;
    }
  | {
      ok: false;
      reason: "ROOM_NOT_FOUND" | "ROOM_CLOSED" | "ROOM_FULL";
    };

const ROOM_SELECT = `
  SELECT
    r.id,
    r.name,
    r.max_participants,
    r.password_hash,
    r.password_salt,
    r.created_by,
    r.admin_user_id,
    r.status,
    r.created_at,
    r.updated_at,
    r.closed_at,
    (SELECT COUNT(*) FROM room_participants p
      WHERE p.room_id = r.id AND p.left_at IS NULL) AS participant_count,
    (SELECT p.email FROM room_participants p
      WHERE p.room_id = r.id AND p.user_id = r.created_by
      ORDER BY p.join_order ASC LIMIT 1) AS creator_email
  FROM rooms r
`;

function generateRoomId(): string {
  const bytes = new Uint8Array(ROOM_ID_LENGTH);
  crypto.getRandomValues(bytes);
  return Array.from(
    bytes,
    (byte) => ROOM_ID_ALPHABET[byte % ROOM_ID_ALPHABET.length],
  ).join("");
}

function isRoomStatus(value: string): value is RoomStatus {
  return value === "active" || value === "closed";
}

function isRoomRole(value: string): value is RoomRole {
  return value === "admin" || value === "member";
}

function mapRoomRecord(row: RoomQueryRow): RoomRecord {
  return {
    id: row.id,
    name: row.name,
    maxParticipants: row.max_participants,
    passwordHash: row.password_hash,
    passwordSalt: row.password_salt,
    createdBy: row.created_by,
    adminUserId: row.admin_user_id,
    status: isRoomStatus(row.status) ? row.status : "closed",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    closedAt: row.closed_at,
    participantCount: Number(row.participant_count ?? 0),
    creatorEmail: row.creator_email,
  };
}

function mapParticipant(row: ParticipantRow): RoomParticipant {
  return {
    userId: row.user_id,
    email: row.email,
    role: isRoomRole(row.role) ? row.role : "member",
    joinOrder: row.join_order,
    joinedAt: row.joined_at,
  };
}

export function toRoomSummary(record: RoomRecord): RoomSummary {
  return {
    id: record.id,
    name: record.name,
    maxParticipants: record.maxParticipants,
    hasPassword: Boolean(record.passwordHash),
    createdBy: record.createdBy,
    creatorEmail: record.creatorEmail,
    adminUserId: record.adminUserId,
    status: record.status,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    closedAt: record.closedAt,
    participantCount: record.participantCount,
  };
}

export async function getRoomRecord(
  db: D1Database,
  roomId: string,
): Promise<RoomRecord | null> {
  const row = await db
    .prepare(`${ROOM_SELECT} WHERE r.id = ?`)
    .bind(roomId)
    .first<RoomQueryRow>();
  return row ? mapRoomRecord(row) : null;
}

export async function listActiveRooms(db: D1Database): Promise<RoomSummary[]> {
  const result = await db
    .prepare(
      `${ROOM_SELECT} WHERE r.status = 'active' ORDER BY r.created_at DESC LIMIT 100`,
    )
    .all<RoomQueryRow>();
  return (result.results ?? []).map((row) =>
    toRoomSummary(mapRoomRecord(row)),
  );
}

function participantSelect(): string {
  return `
    SELECT room_id, user_id, email, role, join_order, joined_at, left_at
    FROM room_participants
  `;
}

export async function getRoomParticipants(
  db: D1Database,
  roomId: string,
): Promise<RoomParticipant[]> {
  const result = await db
    .prepare(
      `${participantSelect()}
       WHERE room_id = ? AND left_at IS NULL
       ORDER BY join_order ASC`,
    )
    .bind(roomId)
    .all<ParticipantRow>();
  return (result.results ?? []).map(mapParticipant);
}

export async function getActiveRoomParticipant(
  db: D1Database,
  roomId: string,
  userId: string,
): Promise<RoomParticipant | null> {
  const row = await db
    .prepare(
      `${participantSelect()}
       WHERE room_id = ? AND user_id = ? AND left_at IS NULL`,
    )
    .bind(roomId, userId)
    .first<ParticipantRow>();
  return row ? mapParticipant(row) : null;
}

export async function createRoom(
  db: D1Database,
  input: CreateRoomInput,
): Promise<RoomSummary> {
  const now = new Date().toISOString();

  for (let attempt = 0; attempt < ROOM_ID_ATTEMPTS; attempt += 1) {
    const id = generateRoomId();
    try {
      await db.batch([
        db
          .prepare(
            `INSERT INTO rooms (
               id, name, max_participants, password_hash, password_salt,
               created_by, admin_user_id, status, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
          )
          .bind(
            id,
            input.name,
            input.maxParticipants,
            input.passwordHash,
            input.passwordSalt,
            input.createdBy,
            input.createdBy,
            now,
            now,
          ),
        db
          .prepare(
            `INSERT INTO room_participants (
               room_id, user_id, email, role, join_order, joined_at, left_at
             ) VALUES (?, ?, ?, 'admin', 1, ?, NULL)`,
          )
          .bind(id, input.createdBy, input.creatorEmail, now),
      ]);

      return {
        id,
        name: input.name,
        maxParticipants: input.maxParticipants,
        hasPassword: Boolean(input.passwordHash),
        createdBy: input.createdBy,
        creatorEmail: input.creatorEmail,
        adminUserId: input.createdBy,
        status: "active",
        createdAt: now,
        updatedAt: now,
        closedAt: null,
        participantCount: 1,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const isIdCollision =
        message.includes("UNIQUE constraint failed: rooms.id") ||
        message.includes("PRIMARY KEY constraint failed");
      if (isIdCollision && attempt < ROOM_ID_ATTEMPTS - 1) {
        continue;
      }
      throw error;
    }
  }

  throw new Error("Failed to generate a unique room id");
}

export async function setRoomAdmin(
  db: D1Database,
  roomId: string,
  adminUserId: string,
  updatedAt: string = new Date().toISOString(),
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `UPDATE rooms SET admin_user_id = ?, updated_at = ?
         WHERE id = ? AND status = 'active'`,
      )
      .bind(adminUserId, updatedAt, roomId),
    db
      .prepare(
        `UPDATE room_participants SET role = 'member'
         WHERE room_id = ? AND role = 'admin' AND user_id != ?`,
      )
      .bind(roomId, adminUserId),
    db
      .prepare(
        `UPDATE room_participants SET role = 'admin'
         WHERE room_id = ? AND user_id = ? AND left_at IS NULL`,
      )
      .bind(roomId, adminUserId),
  ]);
}

export async function updateRoomPassword(
  db: D1Database,
  roomId: string,
  adminUserId: string,
  passwordHash: string | null,
  passwordSalt: string | null,
): Promise<RoomRecord | null> {
  const now = new Date().toISOString();
  const result = await db
    .prepare(
      `UPDATE rooms
       SET password_hash = ?, password_salt = ?, updated_at = ?
       WHERE id = ? AND status = 'active' AND admin_user_id = ?`,
    )
    .bind(passwordHash, passwordSalt, now, roomId, adminUserId)
    .run();
  if (result.meta.changes === 0) return null;
  return await getRoomRecord(db, roomId);
}

export async function closeRoomInDb(
  db: D1Database,
  roomId: string,
  closedAt: string = new Date().toISOString(),
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `UPDATE rooms
         SET status = 'closed', closed_at = COALESCE(closed_at, ?), updated_at = ?
         WHERE id = ? AND status = 'active'`,
      )
      .bind(closedAt, closedAt, roomId),
    db
      .prepare(
        `UPDATE room_participants
         SET left_at = COALESCE(left_at, ?)
         WHERE room_id = ? AND left_at IS NULL`,
      )
      .bind(closedAt, roomId),
  ]);
}

export interface LeaveParticipantResult {
  room: RoomRecord;
  participants: RoomParticipant[];
  newAdminUserId: string | null;
  roomClosed: boolean;
}

export async function leaveRoomParticipant(
  db: D1Database,
  roomId: string,
  userId: string,
  leftAt: string = new Date().toISOString(),
  onlineUserIds?: ReadonlySet<string>,
): Promise<LeaveParticipantResult | null> {
  const room = await getRoomRecord(db, roomId);
  if (!room) return null;

  if (room.status !== "active") {
    return {
      room,
      participants: await getRoomParticipants(db, roomId),
      newAdminUserId: null,
      roomClosed: true,
    };
  }

  await db
    .prepare(
      `UPDATE room_participants
       SET left_at = ?, role = 'member'
       WHERE room_id = ? AND user_id = ? AND left_at IS NULL`,
    )
    .bind(leftAt, roomId, userId)
    .run();

  let participants = await getRoomParticipants(db, roomId);
  if (participants.length === 0) {
    await closeRoomInDb(db, roomId, leftAt);
    const closed = await getRoomRecord(db, roomId);
    return {
      room: closed ?? room,
      participants: [],
      newAdminUserId: null,
      roomClosed: true,
    };
  }

  let newAdminUserId: string | null = null;
  if (room.adminUserId === userId) {
    const online = onlineUserIds ?? new Set<string>();
    const next =
      participants.find((participant) => online.has(participant.userId)) ??
      participants[0];
    if (next) {
      newAdminUserId = next.userId;
      await setRoomAdmin(db, roomId, next.userId, leftAt);
      participants = await getRoomParticipants(db, roomId);
    }
  }

  const updated = await getRoomRecord(db, roomId);
  return {
    room: updated ?? room,
    participants,
    newAdminUserId,
    roomClosed: false,
  };
}

export async function joinRoom(
  db: D1Database,
  input: { roomId: string; userId: string; email: string },
): Promise<JoinRoomResult> {
  const { roomId, userId, email } = input;
  const room = await getRoomRecord(db, roomId);
  if (!room) return { ok: false, reason: "ROOM_NOT_FOUND" };
  if (room.status !== "active") return { ok: false, reason: "ROOM_CLOSED" };

  const now = new Date().toISOString();
  const existing = await db
    .prepare(
      `${participantSelect()} WHERE room_id = ? AND user_id = ?`,
    )
    .bind(roomId, userId)
    .first<ParticipantRow>();

  if (existing && existing.left_at === null) {
    if (existing.email !== email) {
      await db
        .prepare(
          `UPDATE room_participants SET email = ?
           WHERE room_id = ? AND user_id = ? AND left_at IS NULL`,
        )
        .bind(email, roomId, userId)
        .run();
    }
    return await buildJoinSuccess(db, roomId, userId, true);
  }

  if (existing) {
    const result = await db
      .prepare(
        `UPDATE room_participants
         SET email = ?,
             role = 'member',
             join_order = (
               SELECT COALESCE(MAX(join_order), 0) + 1
               FROM room_participants
               WHERE room_id = ?
             ),
             joined_at = ?,
             left_at = NULL
         WHERE room_id = ? AND user_id = ? AND left_at IS NOT NULL
           AND (
             SELECT COUNT(*) FROM room_participants
             WHERE room_id = ? AND left_at IS NULL
           ) < (
             SELECT max_participants FROM rooms
             WHERE id = ? AND status = 'active'
           )`,
      )
      .bind(email, roomId, now, roomId, userId, roomId, roomId)
      .run();

    if (result.meta.changes > 0) {
      return await buildJoinSuccess(db, roomId, userId, false);
    }
  } else {
    const result = await db
      .prepare(
        `INSERT INTO room_participants (
           room_id, user_id, email, role, join_order, joined_at, left_at
         )
         SELECT ?, ?, ?, 'member', COALESCE(MAX(join_order), 0) + 1, ?, NULL
         FROM room_participants
         WHERE room_id = ?
         HAVING (
           SELECT COUNT(*) FROM room_participants
           WHERE room_id = ? AND left_at IS NULL
         ) < (
           SELECT max_participants FROM rooms
           WHERE id = ? AND status = 'active'
         )`,
      )
      .bind(roomId, userId, email, now, roomId, roomId, roomId)
      .run();

    if (result.meta.changes > 0) {
      return await buildJoinSuccess(db, roomId, userId, false);
    }
  }

  const latest = await getRoomRecord(db, roomId);
  if (!latest) return { ok: false, reason: "ROOM_NOT_FOUND" };
  if (latest.status !== "active") return { ok: false, reason: "ROOM_CLOSED" };
  return { ok: false, reason: "ROOM_FULL" };
}

async function buildJoinSuccess(
  db: D1Database,
  roomId: string,
  userId: string,
  reused: boolean,
): Promise<JoinRoomResult> {
  const now = new Date().toISOString();
  await db
    .prepare(
      `UPDATE rooms SET updated_at = ? WHERE id = ? AND status = 'active'`,
    )
    .bind(now, roomId)
    .run();

  const [room, participant, participants] = await Promise.all([
    getRoomRecord(db, roomId),
    getActiveRoomParticipant(db, roomId, userId),
    getRoomParticipants(db, roomId),
  ]);

  if (!room || !participant) {
    return { ok: false, reason: room ? "ROOM_FULL" : "ROOM_NOT_FOUND" };
  }

  return {
    ok: true,
    room: toRoomSummary(room),
    participant,
    participants,
    reused,
  };
}
