const test = require("node:test");
const assert = require("node:assert/strict");

const ocr = require("../lib/local-ocr");

test("OCR client stays disabled unless a loopback endpoint is configured", () => {
  assert.equal(ocr.ocrConfig({}).enabled, false);
  assert.equal(ocr.ocrConfig({ GORIDE_OCR_URL: "https://api.example.com" }).enabled, false);
  assert.equal(ocr.ocrConfig({ GORIDE_OCR_URL: "http://127.0.0.1:9000" }).enabled, true);
});

test("OCR client returns null when disabled", async () => {
  const result = await ocr.extract("data:image/png;base64,AAAA", { env: {} });
  assert.equal(result, null);
});

test("OCR client parses a successful loopback response", async () => {
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({ text: "DRIVING LICENCE 01-02-03456789", confidence: 0.9 })
  });
  const result = await ocr.extract("data:image/png;base64,AAAA", {
    env: { GORIDE_OCR_URL: "http://127.0.0.1:9000" },
    fetchImpl
  });
  assert.equal(result.text, "DRIVING LICENCE 01-02-03456789");
  assert.equal(result.confidence, 0.9);
});

test("OCR client returns null on HTTP failure", async () => {
  const fetchImpl = async () => ({ ok: false, json: async () => null });
  const result = await ocr.extract("data:image/png;base64,AAAA", {
    env: { GORIDE_OCR_URL: "http://127.0.0.1:9000" },
    fetchImpl
  });
  assert.equal(result, null);
});