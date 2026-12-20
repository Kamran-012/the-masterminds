const test = require("node:test");
const assert = require("node:assert/strict");
const stt = require("../lib/call-stt");
const rec = require("../lib/call-recording");
const { placeVocabulary } = require("../lib/call-vocabulary");

const audio = Buffer.from("RIFF0000WAVEfmt ").toString("base64");
const reply = obj => async (url, init) => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] }), url, init });

test("the place list holds every curated landmark with its Nepali name and the mapped Biratnagar places", () => {
  const list = placeVocabulary();
  assert.match(list, /^Traffic Chowk \(ट्राफिक चोक\), Koshi Hospital \(कोशी अस्पताल\)/);
  assert.ok(list.split(", ").length > 900, "about a thousand names");
  assert.equal(new Set(list.split(", ").map(n => n.toLowerCase())).size, list.split(", ").length, "each name once");
});

test("with a place list, Gemini is told the names and returns pickup, drop-off and vehicle", async () => {
  let sent;
  const out = await stt.transcribe({ audio, mimeType: "audio/wav", env: { GEMINI_API_KEY: "k" }, places: "Traffic Chowk, Koshi Hospital",
    fetchImpl: async (url, init) => { sent = JSON.parse(init.body); return reply({ transcript: "ट्राफिक चोक बाट कोशी अस्पताल", pickup: "Traffic Chowk", destination: "Koshi Hospital", vehicle: "Bike" })(url, init); } });
  const prompt = sent.contents[0].parts[0].text;
  assert.match(prompt, /'X bata Y'/);
  assert.match(prompt, /GoRide's own recorded greeting played to the caller; leave that out/);
  assert.match(prompt, /write it exactly as spelled here: Traffic Chowk, Koshi Hospital\./);
  assert.deepEqual(Object.keys(sent.generationConfig.responseJsonSchema.properties), ["transcript", "pickup", "destination", "vehicle"]);
  assert.deepEqual({ ...out, model: undefined }, { transcript: "ट्राफिक चोक बाट कोशी अस्पताल", pickup: "Traffic Chowk", destination: "Koshi Hospital", vehicle: "bike", model: undefined });
});

test("without a place list the call desk's request is unchanged", async () => {
  let sent;
  const out = await stt.transcribe({ audio, mimeType: "audio/wav", env: { GEMINI_API_KEY: "k" },
    fetchImpl: async (url, init) => { sent = JSON.parse(init.body); return reply({ transcript: "hello" })(url, init); } });
  assert.doesNotMatch(sent.contents[0].parts[0].text, /bata/);
  assert.deepEqual(Object.keys(sent.generationConfig.responseJsonSchema.properties), ["transcript"]);
  assert.equal(out.pickup, undefined);
});

function deps(heard, turns, booked = []) {
  const logs = [];
  return {
    logs, booked,
    normalizePhone: p => p,
    transcribe: async () => heard,
    firstTurn: async text => { turns.push(text); return turns.length === 1 && text === heard.transcript && heard.firstOk
      ? confirmFor(text) : text.includes(" bata ") && !text.includes("garbled") ? confirmFor(text) : { action: "listen", state: { pickup: null, destination: null } }; },
    book: async (out) => { booked.push(out.booking); return { action: "booked", rideId: "R1", fare: 100 }; },
    sendSms: async () => {}, alertAdmin: async () => {},
    log: (event, detail) => logs.push(event)
  };
}
function confirmFor(text) {
  const [a, b] = text.split(" bata ");
  return { action: "confirm", state: { pickup: { bookingName: a, phrase: "" }, destination: { bookingName: b.replace(/ bike$/, "") }, vehicle: "Bike", fare: 100 } };
}

test("when the words don't match but Gemini named both places, GoRide books those places", async () => {
  const turns = [];
  const d = deps({ transcript: "garbled phone words", pickup: "Traffic Chowk", destination: "Koshi Hospital", vehicle: "bike" }, turns);
  const out = await rec.handleRecording({ id: "x", phone: "9800000001", audio, mimeType: "audio/wav", lang: "ne" }, d);
  assert.equal(out.body.action, "booked");
  assert.deepEqual(turns, ["garbled phone words", "Traffic Chowk bata Koshi Hospital bike"]);
  assert.equal(d.booked[0].pickup, "Traffic Chowk");
  assert.ok(d.logs.includes("matched_from_named_places"));
});

test("with only one place named, it still asks the rider to call again", async () => {
  const turns = [];
  const d = deps({ transcript: "garbled phone words", pickup: "Traffic Chowk", destination: "" }, turns);
  const out = await rec.handleRecording({ id: "y", phone: "9800000001", audio, mimeType: "audio/wav", lang: "ne" }, d);
  assert.equal(out.body.action, "unclear");
  assert.deepEqual(turns, ["garbled phone words"]);
});

test("Gemini's named pickup plus the destination the words matched makes a full trip", async () => {
  const turns = [];
  const d = {
    normalizePhone: p => p,
    transcribe: async () => ({ transcript: "mumble Koshi Hospital jane", pickup: "Traffic Chowk", destination: "" }),
    firstTurn: async text => { turns.push(text); return text.includes(" bata ") ? confirmFor(text)
      : { action: "listen", state: { pickup: null, destination: { bookingName: "Koshi Hospital" }, asking: "pickup", options: [] } }; },
    book: async out => ({ action: "booked", rideId: "R2", fare: 90 }),
    sendSms: async () => {}, alertAdmin: async () => {}, log: () => {}
  };
  const out = await rec.handleRecording({ id: "z", phone: "9800000001", audio, mimeType: "audio/wav", lang: "ne" }, d);
  assert.equal(out.body.action, "booked");
  assert.deepEqual(turns, ["mumble Koshi Hospital jane", "Traffic Chowk bata Koshi Hospital"]);
});
