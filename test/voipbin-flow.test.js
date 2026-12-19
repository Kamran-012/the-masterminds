"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createGoRideAiInstructions, createGoRideInboundFlow } = require("../lib/voipbin-flow");

test("creates a Nepali-only inbound flow with OTP verification", () => {
  const flow = createGoRideInboundFlow({
    aiId: "ai-resource-123",
    publicBaseUrl: "https://goride.example",
    webhookSecret: "test-secret-for-voipbin-flow-at-least-32-chars"
  });
  assert.equal(flow.actions[0].type, "answer");
  assert.equal(flow.actions[1].type, "ai_talk");
  assert.equal(flow.actions[1].option.assistance_id, "ai-resource-123");
  assert.ok(flow.actions.some(action => action.type === "digits_receive" && action.option.length === 6));
  assert.ok(flow.actions.some(action => action.option?.uri?.endsWith("/api/voice/voipbin/otp/booking")));
  assert.match(createGoRideAiInstructions(), /सधैँ नेपाली भाषामा मात्र बोल्नुहोस्/);
});

test("rejects insecure callback URLs and weak secrets", () => {
  assert.throws(() => createGoRideInboundFlow({
    aiId: "ai-1", publicBaseUrl: "http://goride.example",
    webhookSecret: "test-secret-for-voipbin-flow-at-least-32-chars"
  }), /HTTPS/);
  assert.throws(() => createGoRideInboundFlow({
    aiId: "ai-1", publicBaseUrl: "https://goride.example", webhookSecret: "short"
  }), /32 characters/);
});

test("does not put credentials in the AI prompt", () => {
  const prompt = createGoRideAiInstructions();
  assert.doesNotMatch(prompt, /secret|api.?key|password/i);
});
