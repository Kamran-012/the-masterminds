"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createGoRideAiInstructions, createGoRideInboundFlow } = require("../lib/voipbin-flow");

test("creates a Nepali-only inbound flow with OTP verification", () => {
  const flow = createGoRideInboundFlow({
    aiId: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a1001",
    publicBaseUrl: "https://goride.example",
    webhookSecret: "test-secret-for-voipbin-flow-at-least-32-chars"
  });
  assert.equal(flow.actions[0].type, "answer");
  assert.equal(flow.actions[1].type, "ai_talk");
  assert.equal(flow.actions[1].option.assistance_id, "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a1001");
  assert.equal(flow.actions.filter(action => action.type === "digits_receive" && action.option.length === 6).length, 5);
  assert.ok(flow.actions.some(action => action.type === "branch" && action.option.variable === "ok" && action.option.default_target_id === "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0019"));
  assert.equal(flow.actions.filter(action => action.option?.uri?.endsWith("/api/voice/voipbin/otp/booking")).length, 5);
  const branches = flow.actions.filter(action => action.type === "branch");
  const ids = new Set(flow.actions.map(action => action.id).filter(Boolean));
  for (const branch of branches) {
    for (const targetId of Object.values(branch.option.target_ids || {})) assert.ok(ids.has(targetId));
    if (branch.option.default_target_id) assert.ok(ids.has(branch.option.default_target_id));
  }
  for (const action of flow.actions.filter(action => action.id)) {
    assert.match(action.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  }
  assert.match(createGoRideAiInstructions(), /सधैँ नेपाली भाषामा मात्र बोल्नुहोस्/);
  assert.match(createGoRideAiInstructions(), /run_llm true/);
});

test("rejects insecure callback URLs and weak secrets", () => {
  assert.throws(() => createGoRideInboundFlow({
    aiId: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a1001", publicBaseUrl: "http://goride.example",
    webhookSecret: "test-secret-for-voipbin-flow-at-least-32-chars"
  }), /HTTPS/);
  assert.throws(() => createGoRideInboundFlow({
    aiId: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a1001", publicBaseUrl: "https://goride.example", webhookSecret: "short"
  }), /32 characters/);
});

test("rejects a non-UUID AI resource identifier", () => {
  assert.throws(() => createGoRideInboundFlow({
    aiId: "not-a-uuid",
    publicBaseUrl: "https://goride.example",
    webhookSecret: "test-secret-for-voipbin-flow-at-least-32-chars"
  }), /valid VoIPBin AI UUID/);
});

test("does not put credentials in the AI prompt", () => {
  const prompt = createGoRideAiInstructions();
  assert.doesNotMatch(prompt, /secret|api.?key|password/i);
});
