import test from "node:test";
import assert from "node:assert/strict";
import { INITIAL_MEETING_POLICY as policy } from "../packages/contracts/src/meeting.ts";
import {
  MeetingDomainError, createMeetingState, occupiedSlots, reserveRoom,
  confirmRoomActive, admitEmployee, requestEndRoom, confirmRoomEnded,
} from "../packages/meetings/src/domain.ts";

const member = (employeeId, role = "employee", organizationId = "demo_org") =>
  ({ employeeId, role, organizationId });
const host = member("host_1", "host");
const otherHost = member("host_2", "host");
const initial = () => createMeetingState("demo_org");
const active = () => confirmRoomActive(reserveRoom(initial(), host, "room_a"), "room_a");
const expectCode = (action, code) => assert.throws(action, e => e instanceof MeetingDomainError && e.code === code);
const room = (state, id = "room_a") => state.rooms.find(r => r.roomId === id);

test("confirmed benchmark is two rooms with 13 people each", () => {
  assert.equal(policy.concurrentRooms, 2);
  assert.equal(policy.participantsPerRoom, 13);
  assert.equal(policy.concurrentRooms * policy.participantsPerRoom, 26);
});
test("reservation initializes a host seat and preserves original state", () => {
  const before = initial();
  const after = reserveRoom(before, host, "room_a");
  assert.equal(before.rooms.length, 0);
  assert.equal(room(after).status, "starting");
  assert.deepEqual(room(after).participants, [{ employeeId: "host_1", role: "host" }]);
  assert.equal(occupiedSlots(after), 1);
});
test("duplicate reservation by same host is idempotent", () => {
  const state = reserveRoom(initial(), host, "room_a");
  assert.equal(reserveRoom(state, host, "room_a"), state);
});
test("room identity does not transfer to a different host", () => {
  expectCode(() => reserveRoom(active(), otherHost, "room_a"), "ROOM_ID_CONFLICT");
});
test("ordinary employee and admin cannot reserve host slots", () => {
  for (const role of ["employee", "admin"]) {
    expectCode(() => reserveRoom(initial(), member("person", role), "room_a"), "FORBIDDEN");
  }
});
test("wrong organization cannot reserve or admit participants", () => {
  const outsider = member("outsider", "host", "other_org");
  expectCode(() => reserveRoom(initial(), outsider, "room_a"), "FORBIDDEN");
  expectCode(() => admitEmployee(active(), "room_a", host, outsider), "FORBIDDEN");
  expectCode(() => admitEmployee(active(), "room_a", outsider, member("person")), "FORBIDDEN");
});
test("two starting or active rooms consume both slots", () => {
  const state = reserveRoom(active(), otherHost, "room_b");
  assert.equal(occupiedSlots(state), 2);
  expectCode(() => reserveRoom(state, host, "room_c"), "ROOM_CAPACITY_REACHED");
});
test("starting room requires confirmed media activation before admission", () => {
  const state = reserveRoom(initial(), host, "room_a");
  expectCode(() => admitEmployee(state, "room_a", host, member("employee_1")), "INVALID_ROOM_STATE");
});
test("confirmation is idempotent", () => {
  const state = active();
  assert.equal(confirmRoomActive(state, "room_a"), state);
});
test("only the host of this room can admit or end", () => {
  const state = active();
  for (const actor of [otherHost, member("host_1", "employee"), member("admin_1", "admin")]) {
    expectCode(() => admitEmployee(state, "room_a", actor, member("employee_1")), "FORBIDDEN");
    expectCode(() => requestEndRoom(state, "room_a", actor), "FORBIDDEN");
  }
});
test("12 additional employees fit; the 14th total participant is rejected", () => {
  let state = active();
  for (let i = 1; i <= 12; i++) state = admitEmployee(state, "room_a", host, member("employee_" + i));
  assert.equal(room(state).participants.length, 13);
  expectCode(() => admitEmployee(state, "room_a", host, member("employee_13")), "PARTICIPANT_CAPACITY_REACHED");
});
test("same participant admission and reconnect do not consume another seat", () => {
  const state = admitEmployee(active(), "room_a", host, member("employee_1"));
  assert.equal(admitEmployee(state, "room_a", host, member("employee_1")), state);
  assert.equal(admitEmployee(state, "room_a", host, host), state);
});
test("two rooms can reserve all 26 independent seats", () => {
  let state = confirmRoomActive(reserveRoom(active(), otherHost, "room_b"), "room_b");
  for (let i = 1; i <= 12; i++) {
    state = admitEmployee(state, "room_a", host, member("a_" + i));
    state = admitEmployee(state, "room_b", otherHost, member("b_" + i));
  }
  assert.equal(state.rooms.reduce((n, r) => n + r.participants.length, 0), 26);
});
test("ending holds slot until verified termination; no more admissions", () => {
  let state = reserveRoom(active(), otherHost, "room_b");
  state = requestEndRoom(state, "room_a", host);
  assert.equal(occupiedSlots(state), 2);
  expectCode(() => reserveRoom(state, host, "room_c"), "ROOM_CAPACITY_REACHED");
  expectCode(() => admitEmployee(state, "room_a", host, member("person")), "INVALID_ROOM_STATE");
  state = confirmRoomEnded(state, "room_a");
  assert.equal(occupiedSlots(state), 1);
  assert.equal(confirmRoomEnded(state, "room_a"), state);
  assert.equal(occupiedSlots(reserveRoom(state, host, "room_c")), 2);
});
test("invalid lifecycle transition and reused ended room ID rejected", () => {
  const state = active();
  expectCode(() => confirmRoomEnded(state, "room_a"), "INVALID_ROOM_STATE");
  const ended = confirmRoomEnded(requestEndRoom(state, "room_a", host), "room_a");
  expectCode(() => confirmRoomActive(ended, "room_a"), "INVALID_ROOM_STATE");
  expectCode(() => reserveRoom(ended, host, "room_a"), "ROOM_ID_CONFLICT");
});
test("unrecognized IDs, roles and missing room fail closed", () => {
  expectCode(() => createMeetingState(""), "INVALID_ID");
  expectCode(() => reserveRoom(initial(), host, "../room"), "INVALID_ID");
  expectCode(() => reserveRoom(initial(), member("person", "owner"), "room_a"), "FORBIDDEN");
  expectCode(() => confirmRoomActive(initial(), "missing"), "ROOM_NOT_FOUND");
});
