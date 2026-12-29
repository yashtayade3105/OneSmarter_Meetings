/**
 * Internal application contracts, NOT an authentication mechanism.
 * Only a trusted, server-side identity adapter may construct principals.
 */
export interface EmployeePrincipal {
  readonly organizationId: string;
  readonly employeeId: string;
  readonly role: "employee" | "host" | "admin";
}

export const INITIAL_MEETING_POLICY = Object.freeze({
  concurrentRooms: 2,
  participantsPerRoom: 13, // 1 host + 12 employees; user-confirmed target
} as const);

export type RoomStatus = "starting" | "active" | "ending" | "ended";

export interface RoomParticipant {
  readonly employeeId: string;
  readonly role: "host" | "employee";
}

export interface MeetingRoom {
  readonly roomId: string;
  readonly organizationId: string;
  readonly hostId: string;
  readonly status: RoomStatus;
  readonly participants: readonly RoomParticipant[];
}

export interface MeetingState {
  readonly organizationId: string;
  readonly rooms: readonly MeetingRoom[];
}

export type MeetingErrorCode =
  | "INVALID_ID"
  | "FORBIDDEN"
  | "ROOM_NOT_FOUND"
  | "ROOM_ID_CONFLICT"
  | "ROOM_CAPACITY_REACHED"
  | "PARTICIPANT_CAPACITY_REACHED"
  | "INVALID_ROOM_STATE";
