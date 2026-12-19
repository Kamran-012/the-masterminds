"use strict";
/* GoRide call desk (public/call.html).
 * Practice: POST /api/calls/preview, books nothing. Live: POST /api/admin/calls/turn (admin sign-in), books on "yes".
 * Each caller turn: listen -> speech to text (Gemini via /api/calls/transcribe, else the browser's own recognition)
 * -> GoRide's reply -> spoken out loud -> listen again, until the call is booked, ended or handed to a person. */
(function () {
  const $ = id => document.getElementById(id);
  const ui = {
    lang: $("lang"), phone: $("callerPhone"), phoneBox: $("phoneBox"), speak: $("speakOut"), start: $("startBtn"),
    talk: $("talkBtn"), end: $("endBtn"), status: $("status"), typed: $("typed"), sendTyped: $("sendTyped"),
    form: $("typeForm"), log: $("log"), handoff: $("handoff"), handoffWhy: $("handoffWhy"), modeNote: $("modeNote")
  };
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const BROWSER_LANG = { ne: "ne-NP", mai: "hi-IN", en: "en-IN" };
  const WHY = {
    asked_for_person: "The caller asked for a person.", place_not_understood: "GoRide couldn't understand the place twice.",
    pickup_unsure: "GoRide wasn't sure of the pickup.", destination_unsure: "GoRide wasn't sure of the destination.",
    unclear_confirmation: "The caller's yes or no wasn't clear.", silence: "The caller didn't answer.",
    active_ride: "This number already has a ride under way.", not_bookable: "That place can't be booked.",
    no_quote: "This trip can't be priced.", too_long: "The call went on too long."
  };
  let mode = "practice";
  let call = null; // { id, state, busy, ended }
  let gemini = true; // try Gemini speech to text first; fall back to the browser after a 503 or 429

  function setStatus(text) { ui.status.textContent = text; }
  function line(who, text, extra) {
    const li = document.createElement("li");
    li.className = "cd-line cd-" + who;
    const b = document.createElement("b");
    b.textContent = who === "caller" ? "Caller" : "GoRide";
    const span = document.createElement("span");
    span.textContent = text;
    li.append(b, span);
    if (extra) { const em = document.createElement("em"); em.textContent = extra; li.append(em); }
    ui.log.append(li);
    li.scrollIntoView({ block: "nearest" });
  }
  function controls(active) {
    ui.start.disabled = active;
    ui.end.disabled = !active;
    ui.talk.disabled = !active;
    ui.typed.disabled = !active;
    ui.sendTyped.disabled = !active;
    ui.lang.disabled = active;
    ui.phone.disabled = active;
  }

  document.querySelectorAll(".cd-mode").forEach(btn => btn.addEventListener("click", () => {
    if (call) return;
    mode = btn.dataset.mode;
    document.querySelectorAll(".cd-mode").forEach(b => { b.classList.toggle("is-active", b === btn); b.setAttribute("aria-pressed", String(b === btn)); });
    ui.phoneBox.hidden = mode !== "live";
    ui.modeNote.textContent = mode === "live"
      ? "Live call desk: put the GoRide phone on speaker next to this computer. A ride is booked when the caller says yes. Needs an admin sign-in."
      : "Practice: talk to GoRide as a caller would. It answers out loud and books nothing.";
  }));

  /* ---------------- speaking ---------------- */
  function voiceFor(lang) {
    const voices = window.speechSynthesis ? speechSynthesis.getVoices() : [];
    const want = lang === "en" ? ["en-IN", "en"] : ["ne", "hi-IN", "hi"];
    for (const w of want) { const v = voices.find(x => x.lang && x.lang.toLowerCase().startsWith(w.toLowerCase())); if (v) return v; }
    return null;
  }
  function say(text, lang) {
    return new Promise(resolve => {
      if (!ui.speak.checked || !window.speechSynthesis || !text) return resolve();
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      const v = voiceFor(lang);
      if (v) { u.voice = v; u.lang = v.lang; } else u.lang = lang === "en" ? "en-IN" : "hi-IN";
      u.rate = 0.95;
      u.onend = u.onerror = () => resolve();
      speechSynthesis.speak(u);
      setTimeout(resolve, 30000);
    });
  }

  /* ---------------- listening ---------------- */
  // Gemini: record until the caller stops talking (about 1.3 s of quiet after speech), at most 15 s.
  async function recordTurn() {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const type = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg", "audio/mp4"].find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || "";
    const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const chunks = [];
    rec.ondataavailable = e => e.data.size && chunks.push(e.data);
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const buf = new Uint8Array(analyser.fftSize);
    let heard = false, quietSince = 0;
    const started = Date.now();
    rec.start(250);
    await new Promise(resolve => {
      const tick = () => {
        if (!call || rec.state !== "recording") return resolve();
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (const x of buf) sum += (x - 128) * (x - 128);
        const loud = Math.sqrt(sum / buf.length) > 6;
        const now = Date.now();
        if (loud) { heard = true; quietSince = 0; } else if (heard && !quietSince) quietSince = now;
        if ((heard && quietSince && now - quietSince > 1300) || now - started > 15000 || (!heard && now - started > 8000)) return resolve();
        requestAnimationFrame(tick);
      };
      tick();
    });
    if (rec.state === "recording") rec.stop();
    await new Promise(r => { rec.onstop = r; if (rec.state === "inactive") r(); });
    stream.getTracks().forEach(t => t.stop());
    ctx.close();
    if (!heard) return { blank: true };
    const blob = new Blob(chunks, { type: (rec.mimeType || type || "audio/webm").split(";")[0] });
    const audio = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(String(fr.result)); fr.readAsDataURL(blob); });
    return { audio, mimeType: blob.type };
  }

  function browserListen(lang) {
    return new Promise((resolve, reject) => {
      if (!SR) return reject(new Error("This browser has no speech recognition. Type what the caller said instead."));
      const r = new SR();
      r.lang = BROWSER_LANG[lang] || "ne-NP";
      r.interimResults = false;
      r.maxAlternatives = 1;
      let text = "";
      r.onresult = e => { text = Array.from(e.results).map(x => x[0].transcript).join(" "); };
      r.onerror = e => (e.error === "no-speech" ? resolve("") : reject(new Error("Speech recognition: " + e.error)));
      r.onend = () => resolve(text);
      r.start();
    });
  }

  async function listenOnce() {
    const lang = ui.lang.value;
    ui.talk.setAttribute("aria-pressed", "true");
    try {
      if (gemini) {
        setStatus("Listening… (speak now)");
        const clip = await recordTurn();
        if (clip.blank) return "";
        setStatus("Turning speech into text…");
        const res = await fetch("/api/calls/transcribe", {
          method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ audio: clip.audio, mimeType: clip.mimeType, lang })
        });
        const body = await res.json().catch(() => ({}));
        if (res.ok) return body.transcript || "";
        if (body.fallback === "browser") { gemini = false; setStatus("Gemini isn't available, so the browser listens instead. Please say it again."); }
        else throw new Error(body.error || "Couldn't turn speech into text.");
      }
      setStatus("Listening… (speak now)");
      return await browserListen(lang);
    } finally {
      ui.talk.setAttribute("aria-pressed", "false");
    }
  }

  /* ---------------- the call ---------------- */
  async function turn(transcript) {
    if (!call || call.busy || call.ended) return;
    call.busy = true;
    try {
      if (transcript) line("caller", transcript);
      const live = mode === "live";
      const res = await fetch(live ? "/api/admin/calls/turn" : "/api/calls/preview", {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ transcript, state: call.state, lang: ui.lang.value, callId: call.id, callerPhone: ui.phone.value })
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = res.status === 401 || res.status === 403 ? "Sign in as an admin to run the live call desk." : (out.error || "GoRide couldn't answer.");
        setStatus(msg);
        call.busy = false;
        if (!call.state) finish(false);
        return;
      }
      call.state = out.state || call.state;
      const extra = out.action === "booked" ? `Booked ${out.rideId}${out.preview ? " (practice, nothing booked)" : ""}` : out.action === "handoff" ? "Hand over to a person" : "";
      line("goride", out.say, extra);
      setStatus("GoRide is speaking…");
      await say(out.say, ui.lang.value);
      call.busy = false;
      if (out.action === "handoff") {
        ui.handoff.hidden = false;
        ui.handoffWhy.textContent = WHY[out.reason] || "";
        return finish(true);
      }
      if (["booked", "end"].includes(out.action)) return finish(true);
      autoListen();
    } catch (error) {
      call.busy = false;
      setStatus(error.message || "Something went wrong.");
    }
  }

  async function autoListen() {
    if (!call || call.ended || call.busy) return;
    try {
      const text = await listenOnce();
      if (!call || call.ended) return;
      await turn(text);
    } catch (error) {
      setStatus((error.message || "Couldn't listen.") + " You can type what the caller said.");
    }
  }

  function finish(keepLog) {
    if (call) call.ended = true;
    call = null;
    controls(false);
    if (window.speechSynthesis) speechSynthesis.cancel();
    if (keepLog) setStatus("Call finished. Press Answer call for the next one.");
  }

  ui.start.addEventListener("click", async () => {
    if (mode === "live" && !/^(\+?977)?\s*9\d{9}$/.test(ui.phone.value.replace(/[\s-]/g, ""))) {
      setStatus("Enter the caller's 10-digit number from the phone screen first.");
      return ui.phone.focus();
    }
    ui.log.textContent = "";
    ui.handoff.hidden = true;
    call = { id: "desk-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8), state: null, busy: false, ended: false };
    controls(true);
    await turn("");
  });
  ui.end.addEventListener("click", () => finish(true));
  ui.talk.addEventListener("click", () => { if (call && !call.busy) autoListen(); });
  ui.form.addEventListener("submit", e => {
    e.preventDefault();
    const text = ui.typed.value.trim();
    if (!text || !call) return;
    ui.typed.value = "";
    turn(text);
  });
  if (window.speechSynthesis) speechSynthesis.getVoices();
})();
