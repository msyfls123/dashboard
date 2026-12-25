import { createSalt, hashPassword, verifyPassword } from "@ebichu-cc/auth";

export interface HashedRoomPassword {
  hash: string;
  salt: string;
}

export async function hashRoomPassword(
  password: string,
): Promise<HashedRoomPassword> {
  const salt = createSalt();
  const hash = await hashPassword(password, salt);
  return { hash, salt };
}

export async function verifyRoomPassword(
  password: string,
  storedHash: string | null,
  storedSalt: string | null,
): Promise<boolean> {
  if (!storedHash || !storedSalt) return false;
  try {
    return await verifyPassword(password, storedHash, storedSalt);
  } catch {
    return false;
  }
}
