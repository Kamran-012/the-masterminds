/* GoRide Place AI demo page (public/place-ai.html).
 * Calls /api/places/understand (docs/PLACE_AI.md), draws pickup and drop on the map,
 * and runs the test set in public/place-ai-cases.json with public/place-ai-score.js.
 * Only reads documented response fields and ignores anything extra, so new fields
 * from the resolver (for example from a retrieval + LLM step) don't break it.
 * ?api=https://other-host overrides where requests go (for testing a preview). */
(function () {
  "use strict";
  const Score = window.PlaceAiScore;
  const params = new URLSearchParams(location.search);
  const API = (params.get("api") || "").replace(/\/$/, "") + "/api/places/understand";
  const BIRATNAGAR = [87.27178, 26.452474];
  const BOUNDS = [[87.225, 26.405], [87.33, 26.505]];
  const GOOD_FROM = 0.8;

  const $ = id => document.getElementById(id);
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  }
  const pct = c => Math.round((Number(c) || 0) * 100) + "%";
  const REL_TEXT = { behind: "Behind", front: "In front of", opposite: "Opposite", near: "Near", inside: "Inside", corner: "At the corner of", gate: "At the gate of" };

  /* ------------------------------- map ------------------------------- */
  let map = null, markers = [], mapReady = false, pendingDraw = null;
  function initMap() {
    if (!window.maplibregl) return;
    map = new maplibregl.Map({
      container: "map", style: "/map-style.json", center: BIRATNAGAR, zoom: 13,
      maxBounds: [[86.9, 26.2], [87.7, 26.95]], attributionControl: { compact: true }, cooperativeGestures: false
    });
    if (window.goRideQuietMissingImages) window.goRideQuietMissingImages(map);
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.on("load", () => {
      map.addSource("pai-areas", { type: "geojson", data: emptyFc() });
      map.addLayer({ id: "pai-areas-fill", type: "fill", source: "pai-areas", paint: { "fill-color": ["get", "color"], "fill-opacity": 0.12 } });
      map.addLayer({ id: "pai-areas-line", type: "line", source: "pai-areas", paint: { "line-color": ["get", "color"], "line-width": 1.5, "line-dasharray": [2, 2] } });
      map.addSource("pai-route", { type: "geojson", data: emptyFc() });
      map.addLayer({ id: "pai-route-line", type: "line", source: "pai-route", layout: { "line-cap": "round" }, paint: { "line-color": "#0f1b2d", "line-width": 3, "line-opacity": 0.75, "line-dasharray": [1, 2] } });
      mapReady = true;
      if (pendingDraw) { draw(pendingDraw); pendingDraw = null; }
    });
  }
  const emptyFc = () => ({ type: "FeatureCollection", features: [] });
  function circle(lng, lat, radiusM, color) {
    const pts = [], n = 48, dLat = radiusM / 111320, dLng = radiusM / (111320 * Math.cos(lat * Math.PI / 180));
    for (let i = 0; i <= n; i++) { const a = (i / n) * 2 * Math.PI; pts.push([lng + dLng * Math.cos(a), lat + dLat * Math.sin(a)]); }
    return { type: "Feature", properties: { color }, geometry: { type: "Polygon", coordinates: [pts] } };
  }
  function pin(kind) {
    const node = h("div", { class: "pai-pin", role: "img", "aria-label": kind === "a" ? "Pickup" : "Drop" });
    const fill = kind === "a" ? "#0f1b2d" : "#d9300e";
    node.innerHTML = `<svg width="36" height="46" viewBox="0 0 34 44" aria-hidden="true"><path d="M17 43C17 43 32 27.6 32 16.5A15 15 0 0 0 2 16.5C2 27.6 17 43 17 43Z" fill="${fill}" stroke="#fff" stroke-width="2"/><text x="17" y="21.5" text-anchor="middle" font-family="Plus Jakarta Sans,sans-serif" font-size="14" font-weight="800" fill="#fff">${kind === "a" ? "A" : "B"}</text></svg>`;
    return node;
  }
  function popupFor(item) {
    const box = h("div", null, h("b", { text: item.name || "" }));
    if (item.nameNe) box.append(h("span", { class: "pai-ne", text: item.nameNe }), h("br"));
    if (item.category) box.append(h("span", { text: item.category + (item.approx ? " · approximate spot" : "") }));
    return new maplibregl.Popup({ offset: 22, closeButton: false }).setDOMContent(box);
  }
  function clearMap() {
    markers.forEach(m => m.remove()); markers = [];
    if (mapReady) { map.getSource("pai-areas").setData(emptyFc()); map.getSource("pai-route").setData(emptyFc()); }
  }
  function draw(ends) {
    if (!map) return;
    if (!mapReady) { pendingDraw = ends; return; }
    clearMap();
    const areas = [], pts = [];
    ends.forEach(({ res, kind }) => {
      if (!res) return;
      (res.candidates || []).slice(1, 5).forEach((c, i) => {
        if (!Number.isFinite(c.lat) || !Number.isFinite(c.lng)) return;
        const dot = h("div", { class: "pai-cand-dot" + (kind === "b" ? " is-b" : ""), title: c.name, text: String(i + 2) });
        markers.push(new maplibregl.Marker({ element: dot }).setLngLat([c.lng, c.lat]).setPopup(popupFor(c)).addTo(map));
        pts.push([c.lng, c.lat]);
      });
      if (Number.isFinite(res.lat) && Number.isFinite(res.lng) && !Score.isHandoff(res)) {
        const best = (res.candidates || [])[0] || res;
        markers.push(new maplibregl.Marker({ element: pin(kind), anchor: "bottom" }).setLngLat([res.lng, res.lat]).setPopup(popupFor(best)).addTo(map));
        pts.push([res.lng, res.lat]);
        if (res.radiusM && (res.relation || res.radiusM > 150)) areas.push(circle(res.lng, res.lat, Math.min(res.radiusM, 1500), kind === "a" ? "#0f1b2d" : "#d9300e"));
      }
    });
    map.getSource("pai-areas").setData({ type: "FeatureCollection", features: areas });
    const [a, b] = ends.map(e => e.res);
    if (a && b && !Score.isHandoff(a) && !Score.isHandoff(b) && Number.isFinite(a.lat) && Number.isFinite(b.lat)) {
      map.getSource("pai-route").setData({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [[a.lng, a.lat], [b.lng, b.lat]] } });
    }
    if (pts.length === 1) map.flyTo({ center: pts[0], zoom: 15.5, duration: 900 });
    else if (pts.length > 1) {
      const bb = pts.reduce((acc, p) => [[Math.min(acc[0][0], p[0]), Math.min(acc[0][1], p[1])], [Math.max(acc[1][0], p[0]), Math.max(acc[1][1], p[1])]], [pts[0], pts[0]]);
      const mobile = matchMedia("(max-width: 860px)").matches;
      map.fitBounds(bb, { padding: mobile ? 40 : { top: 70, bottom: 80, left: 60, right: 60 }, maxZoom: 16, duration: 900 });
    } else map.fitBounds(BOUNDS, { duration: 700 });
  }
  function flyTo(c) { if (map && Number.isFinite(c.lat)) map.flyTo({ center: [c.lng, c.lat], zoom: 16.5, duration: 800 }); }

  /* ----------------------------- asking ------------------------------ */
  async function understand(text) {
    const body = { text, limit: 5 };
    if (!$("useLlm").checked) body.llm = false; // rules scorer only (docs/PLACE_AI.md)
    const res = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (res.status === 404) throw new Error("The place AI isn't on this deployment yet. It needs the branch with /api/places/understand.");
    if (res.status === 429) throw new Error("Too many lookups in a minute. Wait a moment and try again.");
    if (!res.ok) { let msg = ""; try { msg = (await res.json()).error; } catch {} throw new Error(msg || `The place AI answered with an error (${res.status}).`); }
    return res.json();
  }
  // Put a response into { pickup, drop } whatever its mode.
  function split(resp) {
    if (resp.mode === "trip") return { pickup: resp.pickup || null, drop: resp.destination || null };
    const place = resp.place || null;
    return resp.fieldHint === "destination" ? { pickup: null, drop: place } : { pickup: place, drop: null };
  }
  function tone(res) {
    if (Score.isHandoff(res)) return "is-human";
    return res.status === "matched" && res.confidence >= GOOD_FROM ? "is-good" : "is-check";
  }

  function renderEnd(el, res, kind, label) {
    el.replaceChildren();
    if (!res) { el.hidden = true; return; }
    el.hidden = false;
    const t = tone(res);
    el.className = "pai-end " + t;
    const head = h("div", { class: "pai-end-head" }, h("i", { class: "pai-dot pai-dot-" + kind, text: kind.toUpperCase() }), h("span", { class: "pai-end-kind", text: label }));
    el.append(head);
    const human = Score.isHandoff(res);
    if (human) {
      el.append(h("div", { class: "pai-end-name", text: "Not sure where this is" }));
      if (res.name) el.append(h("div", { class: "pai-end-said" }, "Best guess ", h("b", { text: res.name }), ", too weak to book"));
    } else {
      el.append(h("div", { class: "pai-end-name" }, res.name || "", " ", res.nameNe && res.nameNe !== res.name ? h("span", { class: "pai-end-ne", lang: "ne", text: res.nameNe }) : null));
    }
    if (res.text) el.append(h("div", { class: "pai-end-said" }, "Heard ", h("q", { text: res.text })));
    if (res.relation && REL_TEXT[res.relation.type]) {
      el.append(h("span", { class: "pai-rel" }, `${REL_TEXT[res.relation.type]} ${res.name || "this place"}`, res.relation.word ? ` · “${res.relation.word}”` : "", res.relation.side ? `, ${res.relation.side} side` : ""));
    }
    const best = (res.candidates || [])[0];
    if (best && best.approx) el.append(h("span", { class: "pai-approx", text: "Spot is approximate" }));
    if (res.chosenBy) el.append(h("span", { class: "pai-chosen", text: res.chosenBy === "llm" ? "Picked by AI" : "Picked by rules" }));
    const bar = h("span");
    el.append(h("div", { class: "pai-conf", title: "How sure the AI is" }, h("div", { class: "pai-conf-bar" }, bar), h("span", { class: "pai-conf-num", text: pct(res.confidence) })));
    requestAnimationFrame(() => requestAnimationFrame(() => { bar.style.width = Math.max(3, Math.round((res.confidence || 0) * 100)) + "%"; }));
    if (res.reason) el.append(h("p", { class: "pai-why", text: res.reason }));
    const cands = (res.candidates || []).slice(0, 4);
    if (cands.length > 1 || (human && cands.length)) {
      el.append(h("ol", { class: "pai-cands", "aria-label": "Other places it considered" },
        cands.map((c, i) => h("li", null, h("button", { type: "button", onclick: () => flyTo(c) },
          h("span", { class: "pai-cand-rank", text: String(i + 1) }),
          h("span", { class: "pai-cand-name", text: c.label || c.name }),
          c.category ? h("span", { class: "pai-cand-cat", text: c.category }) : null,
          h("span", { class: "pai-cand-score", text: pct(c.score) }))))));
    }
  }

  function renderVerdict(ends) {
    const present = ends.filter(Boolean);
    const v = $("verdict");
    let cls, title, sub, icon;
    if (!present.length || present.some(r => Score.isHandoff(r))) {
      cls = "is-human"; title = "Would hand over to a person";
      sub = present.length ? "It isn't sure about one of the places, so a GoRide helper takes the call instead of guessing." : "It couldn't find a place in that request, so a GoRide helper takes the call.";
      icon = '<path fill="currentColor" d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0 2c-4 0-8 2-8 5v1h16v-1c0-3-4-5-8-5Z"/>';
    } else if (present.every(r => tone(r) === "is-good")) {
      cls = "is-good"; title = "Ready to book";
      sub = "It would read this back to the rider and send a driver.";
      icon = '<path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/>';
    } else {
      cls = "is-check"; title = "Would ask the rider to confirm";
      sub = "It has a good guess but offers the top choices before booking.";
      icon = '<path fill="currentColor" d="M11 7h2v6h-2zm0 8h2v2h-2zm1-13a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z"/>';
    }
    v.className = "pai-verdict " + cls;
    v.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">${icon}</svg>`;
    v.append(h("div", null, title, h("small", { text: sub })));
  }

  // What a phone or SMS caller would get back: the fare from the same pricing the server uses
  // (public/ride-pricing.js) and the SMS text POST /api/voice/bookings sends. Nothing is booked here.
  function renderBooking(pickup, drop) {
    const box = $("booking");
    box.replaceChildren();
    const P = window.GoRidePricing;
    const ok = r => r && !Score.isHandoff(r) && Number.isFinite(r.lat) && Number.isFinite(r.lng);
    if (!P || !ok(pickup) || !ok(drop) || pickup.name === drop.name) { box.hidden = true; return; }
    const a = { lat: pickup.lat, lng: pickup.lng }, b = { lat: drop.lat, lng: drop.lng };
    const rows = [["Bike", "Bike"], ["Auto", "Auto / E-rickshaw"], ["Car", "Car"]].map(([key, label]) => {
      const q = P.quote(key, a, b);
      return q ? h("div", { class: "pai-fare" }, h("b", { text: "NPR " + q.fare }), h("span", { text: label })) : null;
    }).filter(Boolean);
    if (!rows.length) { box.hidden = true; return; }
    const bike = P.quote("Bike", a, b);
    box.append(
      h("h2", { text: `Booking preview · about ${bike.km.toFixed(1)} km` }),
      h("div", { class: "pai-fares" }, rows),
      h("span", { class: "pai-sms-label", text: "SMS the caller gets on a basic phone (preview, no ride booked):" }),
      h("p", { class: "pai-sms", text: `GoRide: We received your phone booking request. Ride ID: R-••••. Fare: NPR ${bike.fare}. We are finding an available driver.` }));
    box.hidden = false;
  }

  function show(resp) {
    const { pickup, drop } = split(resp);
    renderBooking(pickup, drop);
    renderVerdict([pickup, drop]);
    renderEnd($("endPickup"), pickup, "a", "Pickup");
    renderEnd($("endDrop"), drop, "b", "Drop");
    const meta = $("meta"); meta.replaceChildren();
    if (resp.normalized) meta.append("Read as ", h("code", { text: resp.normalized }), " · ");
    if (resp.data && resp.data.places) meta.append(`${Number(resp.data.places).toLocaleString()} Biratnagar places · `);
    if (resp.method === "llm" && resp.llm && resp.llm.used) meta.append(`AI pick${resp.llm.model ? " by " + resp.llm.model : ""} from ${resp.retrieval === "postgres" ? "database" : "built-in"} candidates · `);
    else if (resp.method === "rules") meta.append(`rules pick${resp.llm && resp.llm.error ? " (AI unavailable)" : ""} · `);
    if (Number.isFinite(resp.tookMs)) meta.append(`answered in ${resp.tookMs < 10 ? resp.tookMs.toFixed(1) : Math.round(resp.tookMs)} ms`);
    if (resp.warning) meta.append(h("br"), resp.warning);
    if (resp.attribution) $("attribution").textContent = resp.attribution.replace(/\s*\(https?:[^)]*\)/, "");
    $("result").hidden = false;
    draw([{ res: pickup, kind: "a" }, { res: drop, kind: "b" }]);
  }

  async function ask(text) {
    text = String(text || "").trim();
    if (!text) return;
    const btn = $("goBtn");
    btn.disabled = true; btn.textContent = "Finding…";
    $("askError").hidden = true;
    try { show(await understand(text)); }
    catch (err) { $("askError").textContent = err.message || "Something went wrong."; $("askError").hidden = false; }
    finally { btn.disabled = false; btn.textContent = "Find places"; }
  }

  $("askForm").addEventListener("submit", e => { e.preventDefault(); ask($("askText").value); });
  $("askText").addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(e.target.value); } });
  document.querySelectorAll(".pai-chip:not(.pai-sms-chip)").forEach(chip => chip.addEventListener("click", () => {
    $("askText").value = chip.dataset.text; ask(chip.dataset.text);
  }));

  /* ------------------------------ voice ------------------------------ */
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SR) {
    $("voiceBox").hidden = false;
    let rec = null;
    const mic = $("micBtn"), note = $("voiceNote");
    mic.addEventListener("click", () => {
      if (rec) { rec.stop(); return; }
      rec = new SR();
      rec.lang = $("voiceLang").value;
      rec.interimResults = true; rec.maxAlternatives = 1;
      let finalText = "";
      mic.setAttribute("aria-pressed", "true");
      note.textContent = "Listening… say where to pick up and where to go.";
      rec.onresult = ev => {
        let interim = "";
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const t = ev.results[i][0].transcript;
          if (ev.results[i].isFinal) finalText += t; else interim += t;
        }
        $("askText").value = (finalText + interim).trim();
      };
      rec.onerror = ev => {
        note.textContent = ev.error === "not-allowed" ? "Microphone access was blocked. You can type instead."
          : ev.error === "no-speech" ? "Didn't hear anything. Try again closer to the mic." : "Voice didn't work this time. You can type instead.";
      };
      rec.onend = () => {
        mic.setAttribute("aria-pressed", "false"); rec = null;
        if (finalText.trim()) { note.textContent = ""; ask(finalText); }
        else if (note.textContent.startsWith("Listening")) note.textContent = "";
      };
      try { rec.start(); } catch { mic.setAttribute("aria-pressed", "false"); rec = null; }
    });
  }

  /* ------------------------------- SMS ------------------------------- */
  // Calls /api/sms/preview: the same planner as /api/sms/inbound, but nothing is booked or sent.
  const ACTION_TAG = { book: "would book", ask: "asks again", handoff: "hands to a person", cancel: "cancel", help: "help" };
  async function sendSms(text) {
    text = String(text || "").trim();
    if (!text) return;
    const thread = $("smsThread"), btn = $("smsSend");
    thread.append(h("li", { class: "pai-bubble is-out", text }));
    $("smsText").value = "";
    btn.disabled = true;
    const typing = h("li", { class: "pai-bubble is-in", text: "…" });
    thread.append(typing); thread.scrollTop = thread.scrollHeight;
    try {
      const body = { text };
      if (!$("useLlm").checked) body.llm = false;
      const res = await fetch(API.replace("/api/places/understand", "/api/sms/preview"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (res.status === 404) throw new Error("SMS booking isn't on this deployment yet.");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
      typing.replaceChildren(data.reply, h("small", { text: ACTION_TAG[data.action] || data.action }));
    } catch (err) {
      typing.replaceChildren(err.message || "Something went wrong.");
    } finally {
      btn.disabled = false; thread.scrollTop = thread.scrollHeight;
    }
  }
  $("smsForm").addEventListener("submit", e => { e.preventDefault(); sendSms($("smsText").value); });
  document.querySelectorAll(".pai-sms-chip").forEach(chip => chip.addEventListener("click", () => sendSms(chip.dataset.text)));

  /* ------------------------------ tabs ------------------------------- */
  document.querySelectorAll(".pai-tab").forEach(tab => tab.addEventListener("click", () => selectTab(tab.dataset.pane)));
  function selectTab(id) {
    document.querySelectorAll(".pai-tab").forEach(t => { const on = t.dataset.pane === id; t.classList.toggle("is-active", on); t.setAttribute("aria-selected", String(on)); });
    document.querySelectorAll(".pai-pane").forEach(p => { p.hidden = p.id !== id; });
  }
  // Links from the main app open a tab directly: /place-ai.html#sms or #test.
  const tabFromHash = { "#sms": "paneSms", "#test": "paneTest" }[location.hash];
  if (tabFromHash) selectTab(tabFromHash);

  /* ---------------------------- test set ----------------------------- */
  let cases = [];
  fetch("/place-ai-cases.json").then(r => r.json()).then(d => { cases = d.cases || []; $("caseCount").textContent = cases.length; listCases([]); }).catch(() => {});

  function listCases(results) {
    const byId = new Map(results.map(r => [r.tc.id, r]));
    $("caseList").replaceChildren(...cases.map(tc => {
      const r = byId.get(tc.id);
      const state = !r ? "" : r.grade.ok ? "is-pass" : r.grade.top3 ? "is-top3" : "is-fail";
      const why = r && !r.grade.ok ? (r.error || Object.values(r.grade.ends).filter(g => g && !g.ok).map(g => g.why).join("; ")) : "";
      return h("li", { class: "pai-case " + state }, h("button", { type: "button", title: "Show this on the map", onclick: () => {
        selectTab("paneTry"); $("askText").value = tc.text;
        if (r && r.resp) { show(r.resp); } else ask(tc.text);
      } },
        h("span", { class: "pai-case-mark", text: !r ? "" : r.grade.ok ? "✓" : r.grade.top3 ? "3" : "✕" }),
        h("span", { class: "pai-case-text" }, tc.text, why ? h("span", { class: "pai-case-why", text: why }) : (tc.note ? h("span", { class: "pai-case-why", text: tc.note }) : null)),
        h("span", { class: "pai-case-lang", text: (Score.LANG_NAMES[tc.lang] || tc.lang || "").replace(" (Devanagari)", "") })));
    }));
  }

  $("runAll").addEventListener("click", async () => {
    if (!cases.length) return;
    const btn = $("runAll"); btn.disabled = true;
    const prog = $("runProgress"), bar = prog.firstElementChild; prog.hidden = false;
    const results = [];
    for (let i = 0; i < cases.length; i++) {
      btn.textContent = `Running ${i + 1} of ${cases.length}…`;
      const tc = cases[i];
      try { const resp = await understand(tc.text); results.push({ tc, resp, grade: Score.gradeCase(tc, resp) }); }
      catch (err) { results.push({ tc, error: err.message, grade: { ok: false, top3: false, ends: {} } }); }
      bar.style.width = ((i + 1) / cases.length * 100) + "%";
      if (i % 5 === 4) listCases(results);
    }
    const s = Score.summarise(results);
    $("scoreTiles").replaceChildren(
      h("div", { class: "pai-tile is-hero" }, h("b", { text: pct(s.accuracy) }), h("span", { text: `whole requests right (${s.ok} of ${s.total})` })),
      h("div", { class: "pai-tile" }, h("b", { text: pct(s.endAccuracy) }), h("span", { text: "of named places found" })),
      h("div", { class: "pai-tile" }, h("b", { text: `${s.handoffCorrect}/${s.handoffTotal}` }), h("span", { text: "handed to a person when it should" })));
    $("scoreTiles").hidden = false;
    $("langBars").replaceChildren(...Object.entries(s.byLang).map(([k, v]) => h("div", { class: "pai-lang" },
      h("span", { text: Score.LANG_NAMES[k] || k }),
      h("div", { class: "pai-lang-bar" }, h("span", { style: `width:${Math.round(v.ok / v.total * 100)}%` })),
      h("em", { text: `${v.ok}/${v.total}` }))));
    $("langBars").hidden = false;
    listCases(results);
    btn.disabled = false; btn.textContent = "Run again";
    setTimeout(() => { prog.hidden = true; bar.style.width = "0"; }, 600);
  });

  /* ------------------------------ start ------------------------------ */
  initMap();
  const q = params.get("q");
  if (q) { $("askText").value = q; ask(q); }
})();
