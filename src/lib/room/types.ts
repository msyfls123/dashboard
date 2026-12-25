export type RoomStatus = "active" | "closed";

export type RoomRole = "admin" | "member";

export const ROOM_LIMITS = {
  nameMin: 1,
  nameMax: 50,
  passwordMin: 4,
  passwordMax: 64,
  minParticipants: 2,
  maxParticipants: 4,
} as const;

export interface RoomSummary {
  id: string;
  name: string;
  maxParticipants: number;
  hasPassword: boolean;
  createdBy: string;
  creatorEmail: string | null;
  adminUserId: string;
  status: RoomStatus;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  participantCount: number;
}

export interface RoomParticipant {
  userId: string;
  email: string;
  role: RoomRole;
  joinOrder: number;
  joinedAt: string;
}

export interface RoomJoinResponse {
  room: RoomSummary;
  participant: RoomParticipant;
  participants: RoomParticipant[];
}

export interface RoomJoinError {
  code: string;
  error: string;
}

export interface RoomParticipantPresence extends RoomParticipant {
  online: boolean;
}

export interface ChatMessage {
  id: string;
  fromUserId: string;
  fromEmail: string;
  text: string;
  sentAt: string;
}

export interface QualityPolicy {
  mode: "adaptive" | "forced";
  maxResolution: "720p" | "480p";
  reason: "turn-threshold" | "default";
  relayCount: number;
  maxParticipants: number;
}
