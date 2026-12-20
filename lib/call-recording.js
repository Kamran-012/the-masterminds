"use strict";
/* Book from a recorded phone call: the free way that needs no live voice.
 *
 * The team's Android phone answers GoRide calls by itself and records them (the phone's own call recorder).
 * The rider says where they are going and hangs up. A free phone automation app (Automate) then uploads the
 * recording and the caller's number to POST /api/voice/recordings. Here:
 *
 *   recording -> Gemini speech to text (lib/call-stt.js) -> place AI on the words (lib/call-agent.js first turn)
 *     sure of pickup and drop-off -> book through createPhoneBooking (dispatch, admin + driver alerts, rider SMS)
 *     not sure, or nothing said  -> SMS the rider that the call wasn't clear, and tell the admin
 *
 * The audio is only held in memory while it is processed and is never saved by GoRide. The phone deletes its
 * copy once the upload succeeds (docs/CALL_RECORDING.md).
 *
 * Pure: the server passes in everything that touches the network or the database (deps below). */

const MAX_UPLOAD_BYTES = 1024 * 1024; // lib/call-stt.js's limit: about a minute or two of a phone recording

const TYPES = {
  mp3: "audio/mpeg", mpeg: "audio/mpeg", m4a: "audio/mp4", mp4: "audio/mp4", aac: "audio/aac",
  ogg: "audio/ogg", opus: "audio/ogg", oga: "audio/ogg", wav: "audio/wav", flac: "audio/flac", webm: "audio/webm"
};

function uploadError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

/** The audio type from a Content-Type header or a file name; null when Gemini can't read it (e.g. .amr). */
function audioType(contentType, filename) {
  const type = String(contentType || "").toLowerCase().split(";")[0].trim();
  if (type === "audio/mp3") return "audio/mpeg";
  if (Object.values(TYPES).includes(type)) return type;
  if (["audio/x-m4a", "audio/m4a"].includes(type)) return "audio/mp4";
  const ext = String(filename || "").toLowerCase().split(".").pop();
  return TYPES[ext] || null;
}

/** Split a multipart/form-data body (Buffer) into { name: { filename, type, data: Buffer } }. */
function parseMultipart(body, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(String(contentType || ""));
  if (!m) throw uploadError(400, "BAD_UPLOAD", "The upload has no multipart boundary.");
  const boundary = Buffer.from("--" + (m[1] || m[2]).trim());
  const parts = {};
  let start = body.indexOf(boundary);
  while (start !== -1) {
    start += boundary.length;
    if (body.slice(start, start + 2).toString() === "--") break;
    const next = body.indexOf(boundary, start);
    if (next === -1) break;
    const part = body.slice(start + 2, next - 2); // skip CRLF after the boundary and before the next
    const headerEnd = part.indexOf("\r\n\r\n");
    if (headerEnd !== -1) {
      const headers = part.slice(0, headerEnd).toString("utf8");
      const name = /name="([^"]*)"/i.exec(headers);
      if (name) {
        const filename = /filename="([^"]*)"/i.exec(headers);
        const type = /content-type:\s*([^\r\n]+)/i.exec(headers);
        parts[name[1]] = { filename: filename ? filename[1] : "", type: type ? type[1].trim() : "", data: part.slice(headerEnd + 4) };
      }
    }
    start = next;
  }
  return parts;
}

/**
 * Read an upload in any of three shapes:
 *   multipart/form-data with a file field "audio" (or "file") and fields "phone" and "id"  (Automate's HTTP request)
 *   the raw audio as the body, with ?phone=…&id=… in the URL
 *   JSON { audio (base64), mimeType, phone, id }                                             (tests, scripts)
 * Returns { audio (base64), mimeType, phone, id, lang }.
 */
function readUpload({ contentType, body, query }) {
  const ct = String(contentType || "").toLowerCase();
  let data, type, phone = query.get("phone"), id = query.get("id"), lang = query.get("lang");
  if (ct.startsWith("multipart/form-data")) {
    const parts = parseMultipart(body, contentType);
    const file = parts.audio || parts.file || parts.recording;
    if (!file) throw uploadError(400, "BAD_UPLOAD", "Send the recording in a form field named audio.");
    data = file.data;
    type = audioType(file.type, file.filename);
    phone = parts.phone ? parts.phone.data.toString("utf8") : phone;
    id = parts.id ? parts.id.data.toString("utf8") : id || file.filename;
    lang = parts.lang ? parts.lang.data.toString("utf8") : lang;
  } else if (ct.startsWith("application/json")) {
    let json;
    try { json = JSON.parse(body.toString("utf8")); } catch { throw uploadError(400, "BAD_UPLOAD", "Invalid JSON body."); }
    data = Buffer.from(String(json.audio || "").replace(/^data:[^,]*,/, ""), "base64");
    type = audioType(json.mimeType, "");
    phone = json.phone || phone;
    id = json.id || id;
    lang = json.lang || lang;
  } else {
    data = body;
    type = audioType(contentType, query.get("name") || "");
  }
  if (!data || !data.length) throw uploadError(400, "BAD_UPLOAD", "The recording is empty.");
  if (!type) throw uploadError(415, "BAD_AUDIO", "Send an mp3, m4a, aac, ogg, wav or flac recording. AMR recordings can't be read.");
  if (data.length > MAX_UPLOAD_BYTES) throw uploadError(413, "AUDIO_TOO_LARGE", "The recording is over 1 MB. Keep calls short, or record at a lower quality.");
  id = String(id || "").replace(/[^\w.:-]/g, "").slice(0, 80);
  if (!id) throw uploadError(400, "BAD_UPLOAD", "Send a unique id for the recording (its file name works).");
  return { audio: data.toString("base64"), mimeType: type, phone: String(phone || ""), id, lang: ["ne", "en", "mai"].includes(lang) ? lang : "ne" };
}

const SMS = {
  unclear: "GoRide: Tapai ko call ma bhaneko kura prasta sunina, tesaile ride book bhayena. Kripaya pheri call garnus ra 'kaha bata kaha' bistarai bhannus, jastai 'Rani Mandir bata Traffic Chowk bike'. Dhanyabad.",
  busy: "GoRide: Tapai ko ride book garna sakiyena. Hamro team le chhito phone garchha. Dhanyabad."
};

/**
 * Process one uploaded recording.
 * upload: from readUpload. deps: {
 *   normalizePhone(text) -> "98XXXXXXXX" (throws for anything else)
 *   transcribe({ audio, mimeType, lang }) -> { transcript }   // lib/call-stt.js
 *   firstTurn(transcript, lang) -> call-agent result           // handleCallTurn with no state
 *   book(out, { callId, callerPhone }) -> { action: "booked" | "handoff", rideId, fare, reason }
 *   sendSms({ to, text, idempotencyKey }), alertAdmin(text), log(event, detail)
 * }
 * Returns { status, body } for the phone: 200 means "done, delete the recording"; 429/503 mean "keep it, try later".
 */
async function handleRecording(upload, deps) {
  const log = deps.log || (() => {});
  let callerPhone;
  try { callerPhone = deps.normalizePhone(upload.phone); } catch {
    return { status: 400, body: { ok: false, error: "Send the caller's 10-digit Nepali mobile number as phone." } };
  }
  const callId = "rec:" + upload.id;

  let transcript = "";
  let heard = {};
  try {
    heard = (await deps.transcribe({ audio: upload.audio, mimeType: upload.mimeType, lang: upload.lang })) || {};
    transcript = heard.transcript || "";
  } catch (error) {
    log("stt_failed", { callId, code: error.code || error.name, status: error.status || null, message: String(error.message || "").slice(0, 120) });
    if (error.code === "STT_BUSY") return { status: 429, body: { ok: false, retry: true, error: "Gemini is busy. Keep the recording and upload it again in a minute." } };
    if (["STT_UNAVAILABLE", "STT_NOT_CONFIGURED"].includes(error.code)) return { status: 503, body: { ok: false, retry: true, error: error.message } };
    if (["BAD_AUDIO", "AUDIO_TOO_LARGE"].includes(error.code)) return { status: 400, body: { ok: false, error: error.message } };
    throw error;
  }

  const unclear = async (reason, detail = {}) => {
    log("unclear", { callId, reason, ...detail });
    await Promise.all([
      deps.sendSms({ to: callerPhone, text: SMS.unclear, idempotencyKey: "rec-unclear:" + upload.id })
        .catch(error => log("sms_failed", { callId, code: error.code || "SMS_ERROR" })),
      deps.alertAdmin("GoRide call recording from " + callerPhone + " could not be booked (" + reason + "). Heard: \"" +
        (transcript || "nothing") + "\". The rider was asked by SMS to call again.")
    ]);
    return { status: 200, body: { ok: true, action: "unclear", reason, transcript } };
  };

  if (!transcript.trim()) return unclear("nothing_heard");
  let out = await deps.firstTurn(transcript, upload.lang);
  // The words alone weren't enough, but Gemini named both places from GoRide's list: try those names.
  // Fill each end from Gemini's named place, or else from what the transcript already matched.
  const firstState = out.state || {};
  const pickupName = heard.pickup || (firstState.pickup && firstState.pickup.bookingName) || "";
  const destinationName = heard.destination || (firstState.destination && firstState.destination.bookingName) || "";
  if (out.action !== "confirm" && pickupName && destinationName) {
    const named = pickupName + " bata " + destinationName + (heard.vehicle ? " " + heard.vehicle : "");
    const retry = await deps.firstTurn(named, upload.lang);
    if (retry.action === "confirm") { log("matched_from_named_places", { callId }); out = retry; }
  }
  // A recording can't be asked a follow-up question, so only a trip the place AI is sure of both ends of
  // (the call agent's read-back stage) is booked. Saying the trip on the call is the rider's request; the
  // receipt SMS shows the trip and fare.
  if (out.action !== "confirm" || !out.state || !out.state.pickup || !out.state.destination) {
    const st = out.state || {};
    return unclear(out.action === "handoff" ? (out.reason || "handoff") : "trip_not_sure", {
      // Which part was missing, so the logs show why (place names only, never the caller's words).
      pickup: st.pickup ? st.pickup.bookingName : (st.asking === "pickup" && st.options && st.options.length ? "unsure" : "not heard"),
      destination: st.destination ? st.destination.bookingName : (st.asking === "destination" && st.options && st.options.length ? "unsure" : "not heard"),
      words: transcript.trim().split(/\s+/).length,
      // Place names only: what Gemini picked from GoRide's list, never the caller's words.
      geminiPickup: heard.pickup || "", geminiDestination: heard.destination || ""
    });
  }
  const s = out.state;
  const result = await deps.book({ action: "book", state: s,
    booking: { pickup: s.pickup.bookingName, destination: s.destination.bookingName, pickupPhrase: s.pickup.phrase, vehicle: s.vehicle, fare: s.fare } },
  { callId, callerPhone });
  if (result.action === "booked") {
    log("booked", { callId, rideId: result.rideId });
    return { status: 200, body: { ok: true, action: "booked", rideId: result.rideId, fare: result.fare, transcript } };
  }
  log("not_booked", { callId, reason: result.reason });
  await Promise.all([
    deps.sendSms({ to: callerPhone, text: SMS.busy, idempotencyKey: "rec-handoff:" + upload.id }).catch(error => log("sms_failed", { callId, code: error.code || "SMS_ERROR" })),
    deps.alertAdmin("GoRide call recording from " + callerPhone + " needs a person (" + (result.reason || "not bookable") + "). Heard: \"" + transcript + "\".")
  ]);
  return { status: 200, body: { ok: true, action: "handoff", reason: result.reason, transcript } };
}

module.exports = { readUpload, handleRecording, parseMultipart, audioType, SMS, MAX_UPLOAD_BYTES };
