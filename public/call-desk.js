"use strict";
/* GoRide call desk (public/call.html).
 * Practice: POST /api/calls/preview, books nothing. Live: POST /api/admin/calls/turn (admin sign-in), books on "yes".
 * Each caller turn: listen -> speech to text (Gemini via /api/calls/transcribe, else the browser's own recognition)
 * -> GoRide's reply -> spoken out loud -> listen again, until the call is booked, ended or handed to a person. */
(function () {
  const $ = id => document.getElementById(id);
  const ui = {
    lang: $("lang"), engine: $("engine"), phone: $("callerPhone"), phoneBox: $("phoneBox"), speak: $("speakOut"), start: $("startBtn"),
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
    ui.engine.disabled = active;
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
    if (call && call.live) call.live.stop();
    call = null;
    controls(false);
    if (window.speechSynthesis) speechSynthesis.cancel();
    if (keepLog) setStatus("Call finished. Press Answer call for the next one.");
  }


  /* ---------------- Gemini Live: Gemini talks with the caller and uses GoRide's tools ---------------- */
  function b64FromInt16(int16) {
    const bytes = new Uint8Array(int16.buffer);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function int16FromB64(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return new Int16Array(bytes.buffer, 0, bytes.length >> 1);
  }
  async function postJson(url, body) {
    const res = await fetch(url, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({}));
    return { res, out };
  }

  async function startLive(c) {
    setStatus("Connecting to Gemini Live…");
    const { res, out: cfg } = await postJson("/api/calls/live/token", { lang: ui.lang.value });
    if (!res.ok) return false;
    const { GoogleGenAI, Modality } = await import("https://esm.sh/@google/genai@1");
    const ai = new GoogleGenAI({ apiKey: cfg.token, httpOptions: { apiVersion: "v1beta" } });
    const outCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 24000 });
    const sources = new Set();
    let playAt = 0, callerText = "", gorideText = "", handOver = null, stopped = false;
    const live = { lastCallerWords: "", stop: () => {}, sendText: () => {} };
    c.live = live;

    function play(b64) {
      const pcm = int16FromB64(b64);
      const buf = outCtx.createBuffer(1, pcm.length, 24000);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < pcm.length; i += 1) ch[i] = pcm[i] / 32768;
      const src = outCtx.createBufferSource();
      src.buffer = buf;
      src.connect(outCtx.destination);
      playAt = Math.max(playAt, outCtx.currentTime);
      src.start(playAt);
      playAt += buf.duration;
      sources.add(src);
      src.onended = () => sources.delete(src);
    }
    function silence() { sources.forEach(s => { try { s.stop(); } catch {} }); sources.clear(); playAt = 0; }

    async function runTool(fc) {
      const args = fc.args || {};
      if (fc.name === "quote_trip") {
        const { out } = await postJson("/api/calls/live/quote", args);
        return out;
      }
      if (fc.name === "book_ride") {
        if (mode !== "live") {
          const { out } = await postJson("/api/calls/live/quote", args);
          if (!out.ok) return { ok: false, reason: "places_not_sure" };
          line("goride", "Practice: this would book " + out.pickup.name + " to " + out.destination.name + ", NPR " + out.fare, "Booked R-preview (practice, nothing booked)");
          return { ok: true, rideId: "R-preview", fare: out.fare, note: "Practice call: nothing was booked." };
        }
        const { res: r, out } = await postJson("/api/admin/calls/live-book", { ...args, lastCallerWords: live.lastCallerWords, callId: c.id, callerPhone: ui.phone.value });
        if (!r.ok) return { ok: false, reason: r.status === 401 || r.status === 403 ? "not_signed_in" : (out.error || "error") };
        if (out.ok) line("goride", "Booked " + out.pickup + " to " + out.destination + ", NPR " + out.fare, "Booked " + out.rideId);
        return out;
      }
      if (fc.name === "hand_over") {
        handOver = String(args.reason || "");
        ui.handoff.hidden = false;
        ui.handoffWhy.textContent = handOver;
        return { ok: true, note: "Say a short goodbye; a person is taking the call now." };
      }
      return { ok: false, reason: "unknown_tool" };
    }

    const session = await ai.live.connect({
      model: cfg.model,
      config: {
        responseModalities: [Modality ? Modality.AUDIO : "AUDIO"],
        systemInstruction: cfg.systemInstruction,
        tools: cfg.tools,
        inputAudioTranscription: {},
        outputAudioTranscription: {}
      },
      callbacks: {
        onmessage: async msg => {
          const sc = msg.serverContent;
          if (sc) {
            if (sc.interrupted) silence();
            if (sc.inputTranscription && sc.inputTranscription.text) callerText += sc.inputTranscription.text;
            if (sc.outputTranscription && sc.outputTranscription.text) {
              if (callerText.trim()) { line("caller", callerText.trim()); live.lastCallerWords = callerText.trim(); callerText = ""; }
              gorideText += sc.outputTranscription.text;
            }
            for (const part of (sc.modelTurn && sc.modelTurn.parts) || []) {
              if (part.inlineData && part.inlineData.data) play(part.inlineData.data);
            }
            if (sc.turnComplete) {
              if (gorideText.trim()) line("goride", gorideText.trim());
              gorideText = "";
              setStatus("Listening… the caller can talk any time.");
              if (handOver !== null) setTimeout(() => finish(true), Math.max(0, (playAt - outCtx.currentTime) * 1000) + 300);
            }
          }
          if (msg.toolCall && msg.toolCall.functionCalls) {
            if (callerText.trim()) { line("caller", callerText.trim()); live.lastCallerWords = callerText.trim(); callerText = ""; }
            const functionResponses = [];
            for (const fc of msg.toolCall.functionCalls) {
              let response;
              try { response = await runTool(fc); } catch { response = { ok: false, reason: "tool_failed" }; }
              functionResponses.push({ id: fc.id, name: fc.name, response });
            }
            if (!stopped) session.sendToolResponse({ functionResponses });
          }
        },
        onerror: e => setStatus("Gemini Live error: " + (e && e.message ? e.message : "connection problem") + ". You can end the call and use Step by step."),
        onclose: () => { if (!stopped && call === c) { setStatus("Gemini Live closed the call."); finish(true); } }
      }
    });

    // Microphone: 16 kHz mono PCM, sent as it is spoken.
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    const inCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 });
    const src = inCtx.createMediaStreamSource(stream);
    const proc = inCtx.createScriptProcessor(2048, 1, 1);
    proc.onaudioprocess = e => {
      if (stopped) return;
      const f = e.inputBuffer.getChannelData(0);
      const pcm = new Int16Array(f.length);
      for (let i = 0; i < f.length; i += 1) pcm[i] = Math.max(-32768, Math.min(32767, f[i] * 32768));
      session.sendRealtimeInput({ audio: { data: b64FromInt16(pcm), mimeType: "audio/pcm;rate=16000" } });
    };
    src.connect(proc);
    proc.connect(inCtx.destination);

    live.sendText = text => session.sendClientContent({ turns: [{ role: "user", parts: [{ text }] }], turnComplete: true });
    live.stop = () => {
      if (stopped) return;
      stopped = true;
      try { proc.disconnect(); src.disconnect(); } catch {}
      stream.getTracks().forEach(t => t.stop());
      silence();
      inCtx.close();
      outCtx.close();
      try { session.close(); } catch {}
    };
    ui.talk.disabled = true;
    session.sendClientContent({ turns: [{ role: "user", parts: [{ text: "(The phone call has just been answered. Greet the caller and ask where they want to go.)" }] }], turnComplete: true });
    setStatus("Gemini Live is on the call (" + cfg.model + ").");
    return true;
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
    if (ui.engine.value === "live") {
      const started = await startLive(call).catch(error => { setStatus(error.message); return false; });
      if (started || !call) return;
      if (call.live) { call.live.stop(); call.live = null; }
      setStatus("Gemini Live isn't available right now, so GoRide asks step by step.");
      ui.engine.value = "steps";
    }
    await turn("");
  });
  ui.end.addEventListener("click", () => finish(true));
  ui.talk.addEventListener("click", () => { if (call && !call.busy && !call.live) autoListen(); });
  ui.form.addEventListener("submit", e => {
    e.preventDefault();
    const text = ui.typed.value.trim();
    if (!text || !call) return;
    ui.typed.value = "";
    if (call.live) { line("caller", text); call.live.lastCallerWords = text; call.live.sendText(text); return; }
    turn(text);
  });
  if (window.speechSynthesis) speechSynthesis.getVoices();
})();
