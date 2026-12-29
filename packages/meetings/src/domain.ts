import { INITIAL_MEETING_POLICY } from "../../contracts/src/meeting.ts";
import type {
  EmployeePrincipal,
  MeetingErrorCode,
  MeetingRoom,
  MeetingState,
} from "../../contracts/src/meeting.ts";

/**
 * Pure domain model, not an HTTP API or production concurrency mechanism.
 * A future PostgreSQL adapter must run read/transition/write inside one
 * transaction, enforce capacities independently and reconcile media events.
 */
export class MeetingDomainError extends Error {
  readonly code: MeetingErrorCode;
  constructor(code: MeetingErrorCode) {
    super(code);
    this.name = "MeetingDomainError";
    this.code = code;
  }
}

function fail(code: MeetingErrorCode): never {
  throw new MeetingDomainError(code);
}

function validateIdentifier(value: string): void {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    fail("INVALID_ID");
  }
}

function assertMember(state: MeetingState, actor: EmployeePrincipal): void {
  validateIdentifier(actor.organizationId);
  validateIdentifier(actor.employeeId);
  if (actor.organizationId !== state.organizationId ||
      !["employee", "host", "admin"].includes(actor.role)) {
    fail("FORBIDDEN");
  }
}

export function createMeetingState(organizationId: string): MeetingState {
  validateIdentifier(organizationId);
  return { organizationId, rooms: [] };
}

export function occupiedSlots(state: MeetingState): number {
  // Keep ending rooms reserved until verified media shutdown.
  return state.rooms.filter(room => room.status !== "ended").length;
}

function getRoom(state: MeetingState, roomId: string): MeetingRoom {
  validateIdentifier(roomId);
  return state.rooms.find(room => room.roomId === roomId) ?? fail("ROOM_NOT_FOUND");
}

function replaceRoom(state: MeetingState, room: MeetingRoom): MeetingState {
  return { ...state, rooms: state.rooms.map(item => item.roomId === room.roomId ? room : item) };
}

function assertHost(state: MeetingState, room: MeetingRoom, actor: EmployeePrincipal): void {
  assertMember(state, actor);
  if (actor.role !== "host" || actor.employeeId !== room.hostId) fail("FORBIDDEN");
}

/** Reserve one of two slots, and reserve the host's own seat immediately. */
export function reserveRoom(state: MeetingState, actor: EmployeePrincipal, roomId: string): MeetingState {
  assertMember(state, actor);
  validateIdentifier(roomId);
  if (actor.role !== "host") fail("FORBIDDEN");
  const existing = state.rooms.find(room => room.roomId === roomId);
  if (existing) {
    if (existing.hostId === actor.employeeId && ["starting", "active"].includes(existing.status)) {
      return state;
    }
    fail("ROOM_ID_CONFLICT");
  }
  if (occupiedSlots(state) >= INITIAL_MEETING_POLICY.concurrentRooms) fail("ROOM_CAPACITY_REACHED");
  const room: MeetingRoom = {
    roomId,
    organizationId: state.organizationId,
    hostId: actor.employeeId,
    status: "starting",
    participants: [{ employeeId: actor.employeeId, role: "host" }],
  };
  return { ...state, rooms: [...state.rooms, room] };
}

/** Trusted internal media orchestration event only, not a user operation. */
export function confirmRoomActive(state: MeetingState, roomId: string): MeetingState {
  const room = getRoom(state, roomId);
  if (room.status === "active") return state;
  if (room.status !== "starting") fail("INVALID_ROOM_STATE");
  return replaceRoom(state, { ...room, status: "active" });
}

/**
 * Host admission allocates a seat for an existing verified employee.
 * This does not issue a media token. Identity and atomic persistence are required
 * before connecting this model to an actual meeting service.
 */
export function admitEmployee(
  state: MeetingState,
  roomId: string,
  host: EmployeePrincipal,
  invitee: EmployeePrincipal,
): MeetingState {
  // Validate caller before locating a room to avoid cross-tenant disclosure.
  assertMember(state, host);
  assertMember(state, invitee);
  const room = getRoom(state, roomId);
  assertHost(state, room, host);
  if (room.status !== "active") fail("INVALID_ROOM_STATE");
  if (room.participants.some(p => p.employeeId === invitee.employeeId)) return state;
  if (room.participants.length >= INITIAL_MEETING_POLICY.participantsPerRoom) {
    fail("PARTICIPANT_CAPACITY_REACHED");
  }
  return replaceRoom(state, {
    ...room,
    participants: [...room.participants, { employeeId: invitee.employeeId, role: "employee" }],
  });
}

export function requestEndRoom(state: MeetingState, roomId: string, host: EmployeePrincipal): MeetingState {
  assertMember(state, host);
  const room = getRoom(state, roomId);
  assertHost(state, room, host);
  if (room.status === "ending" || room.status === "ended") return state;
  return replaceRoom(state, { ...room, status: "ending" });
}

/** Only after verified media termination and storage reconciliation. */
export function confirmRoomEnded(state: MeetingState, roomId: string): MeetingState {
  const room = getRoom(state, roomId);
  if (room.status === "ended") return state;
  if (room.status !== "ending") fail("INVALID_ROOM_STATE");
  return replaceRoom(state, { ...room, status: "ended" });
}
