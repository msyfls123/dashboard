import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  assertValidSchema,
  FIXTURES_DIR,
  schema,
  validatorFor,
} from "./room-schema.mjs";

const FIXTURE_DEFS = {
  "admin-changed.json": "AdminChangedMessage",
  "chat-client.json": "ChatClientMessage",
  "chat-server.json": "ChatMessageEnvelope",
  "close-room-client.json": "CloseRoomClientMessage",
  "create-room-request.json": "CreateRoomRequest",
  "create-room-response.json": "CreateRoomResponse",
  "error.json": "ErrorMessage",
  "join-error.json": "JoinError",
  "join-request.json": "JoinRequest",
  "join-response.json": "JoinResponse",
  "leave-client.json": "LeaveClientMessage",
  "media-state-client.json": "MediaStateClientMessage",
  "media-state-server.json": "MediaStateMessage",
  "participant-joined.json": "ParticipantJoinedMessage",
  "participant-left.json": "ParticipantLeftMessage",
  "ping-client.json": "PingClientMessage",
  "pong.json": "PongMessage",
  "quality-policy.json": "QualityPolicyMessage",
  "relay-state-client.json": "RelayStateClientMessage",
  "room-closed.json": "RoomClosedMessage",
  "room-list-response.json": "RoomListResponse",
  "room-state.json": "RoomStateMessage",
  "set-admin-client.json": "SetAdminClientMessage",
  "signal-answer-client.json": "SignalClientMessage",
  "signal-ice-client.json": "SignalClientMessage",
  "signal-offer-client.json": "SignalClientMessage",
  "signal-server.json": "SignalMessage",
  "turn-credentials.json": "TurnCredentials",
};

function readFixture(fileName) {
  return JSON.parse(readFileSync(join(FIXTURES_DIR, fileName), "utf8"));
}

test("every fixture has an expected schema definition", () => {
  const fixtureFiles = readdirSync(FIXTURES_DIR)
    .filter((name) => name.endsWith(".json"))
    .sort();
  assert.deepEqual(fixtureFiles, Object.keys(FIXTURE_DEFS).sort());
});

test("fixtures validate against room protocol schema", async (t) => {
  for (const [fileName, defName] of Object.entries(FIXTURE_DEFS)) {
    await t.test(fileName, () => {
      assertValidSchema(defName, readFixture(fileName), fileName);
    });
  }
});

test("all client/server message variants have fixture coverage", () => {
  const covered = new Set(Object.values(FIXTURE_DEFS));
  for (const group of ["ClientMessage", "ServerMessage"]) {
    const variants = schema.$defs[group].oneOf.map((entry) =>
      entry.$ref.replace("#/$defs/", ""),
    );
    for (const variant of variants) {
      assert.ok(
        covered.has(variant),
        `no fixture covers $defs/${variant} (${group})`,
      );
    }
  }
});

test("invalid messages are rejected", () => {
  assert.equal(validatorFor("RoomStateMessage")({}), false);
  assert.equal(
    validatorFor("SignalClientMessage")({
      type: "signal",
      to: "user_123",
      data: { kind: "unknown" },
    }),
    false,
  );
  assert.equal(
    validatorFor("ChatClientMessage")({
      type: "chat",
      text: "x".repeat(2001),
    }),
    false,
  );
});
