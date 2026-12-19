"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { sealState, openState } = require("../lib/voice-agent");

const env = { VOICE_BOOKING_WEBHOOK_SECRET: "test-secret-for-voice-agent-at-least-32-characters" };

test("voice session state is encrypted and can be restored", () => {
  const state = {
    version: 1,
    callId: "call-test-1",
    callerPhone: "9800000000",
    name: "Test Passenger",
    expiresAt: Date.now() + 60_000
  };
  const token = sealState(state, env);
  assert.notEqual(token, JSON.stringify(state));
  assert.deepEqual(openState(token, env), state);
});

test("voice session token rejects tampering", () => {
  const token = sealState({ version: 1, expiresAt: Date.now() + 60_000 }, env);
  const parts = token.split(".");
  parts[2] = (parts[2][0] === "A" ? "B" : "A") + parts[2].slice(1);
  assert.throws(() => openState(parts.join("."), env));
});

test("voice session token rejects expired sessions", () => {
  const token = sealState({ version: 1, expiresAt: Date.now() - 1 }, env);
  assert.throws(() => openState(token, env), /expired/i);
});
