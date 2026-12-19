/* Driver hotspot assistant panel: where to wait next and which riders can share a ride.
 * Reads GET /api/driver/hotspots (lib/driver-rag.js). Shown only to signed-in drivers. */
(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const esc = value => (window.GoRide?.escapeHTML ? window.GoRide.escapeHTML(value) : String(value ?? ""));
  const REFRESH_MS = 2 * 60000;
  const TEXT = {
    en: { title: "Busy areas next hour", refresh: "Refresh", loading: "Finding busy areas…", rides: "rides expected", waiting: "waiting now",
      drivers: "drivers nearby", away: "min away", navigate: "Directions", pools: "Shared ride chances", corridors: "Busy routes now",
      perHour: "riders/hour", saves: "saves", detour: "longest detour", by: "Analysis", rules: "GoRide rules (Gemini off)",
      demo: "Sample data", demoNote: "Includes sample Biratnagar trips while GoRide builds ride history.", none: "No suggestion right now.", error: "Could not load suggestions." },
    ne: { title: "अर्को एक घण्टा व्यस्त ठाउँ", refresh: "ताजा गर्नुहोस्", loading: "व्यस्त ठाउँ खोज्दै…", rides: "यात्रा अपेक्षित", waiting: "अहिले पर्खिरहेका",
      drivers: "नजिकका चालक", away: "मिनेट टाढा", navigate: "बाटो", pools: "सँगै यात्रा गर्ने मौका", corridors: "अहिले व्यस्त रुट",
      perHour: "यात्रु/घण्टा", saves: "बचत", detour: "बढी घुमाइ", by: "विश्लेषण", rules: "GoRide नियम (Gemini बन्द)",
      demo: "नमुना डेटा", demoNote: "GoRide को यात्रा इतिहास बन्दै गर्दा नमुना विराटनगर यात्रा समावेश छन्।", none: "अहिले सुझाव छैन।", error: "सुझाव लोड हुन सकेन।" }
  };
  let lang = localStorage.getItem("goride.hotspotLang") === "ne" ? "ne" : "en";
  let timer = null;
  let loading = false;
  let lastPosition = null;

  function isDriver() {
    return window.GoRide?.getSession?.()?.role === "driver" && $("driverView")?.classList.contains("active");
  }

  function mount() {
    const panel = $("driverSuggestionPanel");
    if (!panel || $("hotspotAssistant")) return $("hotspotAssistant");
    const box = document.createElement("div");
    box.id = "hotspotAssistant";
    box.className = "hotspot-assistant";
    box.setAttribute("aria-live", "polite");
    const footnote = panel.querySelector(".suggestion-footnote");
    panel.insertBefore(box, footnote || null);
    box.addEventListener("click", event => {
      const action = event.target.closest("[data-hotspot-action]")?.dataset.hotspotAction;
      if (action === "refresh") load(true);
      if (action === "lang") {
        lang = lang === "en" ? "ne" : "en";
        localStorage.setItem("goride.hotspotLang", lang);
        load(true);
      }
    });
    return box;
  }

  function position() {
    return new Promise(resolve => {
      if (!navigator.geolocation) return resolve(lastPosition);
      navigator.geolocation.getCurrentPosition(
        pos => { lastPosition = { lat: pos.coords.latitude, lng: pos.coords.longitude }; resolve(lastPosition); },
        () => resolve(lastPosition),
        { enableHighAccuracy: false, timeout: 5000, maximumAge: 60000 }
      );
    });
  }

  function header(t) {
    return `<div class="hotspot-head"><strong>${t.title}</strong>
      <span><button type="button" class="secondary-btn hotspot-mini" data-hotspot-action="lang">${lang === "en" ? "नेपाली" : "English"}</button>
      <button type="button" class="secondary-btn hotspot-mini" data-hotspot-action="refresh">${t.refresh}</button></span></div>`;
  }

  function render(box, data) {
    const t = TEXT[lang];
    const spots = data.hotspots || [];
    const list = spots.length ? `<ol class="hotspot-list">${spots.map(h => {
      const reason = h.aiReason || (h.reasons || []).slice(0, 2).join(" ");
      const name = lang === "ne" && h.zone.ne ? h.zone.ne : h.zone.name;
      const directions = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(h.zone.lat + "," + h.zone.lng)}`;
      return `<li><div><h3>${esc(name)}</h3>
        <p class="hotspot-facts"><b>${esc(h.expectedRidesNextHour)}</b> ${t.rides} · ${esc(h.openNow)} ${t.waiting} · ${esc(h.nearbyDrivers)} ${t.drivers}${h.etaMinutes != null ? ` · ${esc(h.etaMinutes)} ${t.away}` : ""}</p>
        <p class="hotspot-reason">${esc(reason)}</p></div>
        <a class="hotspot-go" href="${esc(directions)}" target="_blank" rel="noopener">${t.navigate}</a></li>`;
    }).join("")}</ol>` : `<p>${t.none}</p>`;
    const pooling = data.pooling || {};
    const pools = (pooling.live || []).map(p =>
      `<li><strong>${esc(p.size)} × ${esc(p.pickupArea)}</strong> → ${esc(p.dropAreas.join(", "))} · ${t.saves} ${esc(p.savedKm)} km · ${t.detour} ${esc(p.maxDetourPct)}%</li>`).join("");
    const corridors = (pooling.corridors || []).map(c =>
      `<li>${esc(c.from)} → ${esc(c.to)} · ${esc(c.ridersPerHour)} ${t.perHour}</li>`).join("");
    const analysis = data.analysis || {};
    box.innerHTML = header(t) +
      (data.data?.demo ? `<p class="hotspot-demo"><span>${t.demo}</span> ${t.demoNote}</p>` : "") +
      `<p class="suggestion-advice">${esc(analysis.summary || "")}</p>` + list +
      (pooling.available !== false && (pools || corridors || pooling.tip) ? `<div class="hotspot-pools"><strong>${t.pools}</strong>
        ${pooling.tip ? `<p>${esc(pooling.tip)}</p>` : ""}
        ${pools ? `<ul>${pools}</ul>` : ""}
        ${corridors ? `<p class="fine-print">${t.corridors}</p><ul>${corridors}</ul>` : ""}</div>` : (pooling.tip ? `<p class="fine-print">${esc(pooling.tip)}</p>` : "")) +
      `<p class="fine-print">${t.by}: ${analysis.by === "gemini" ? `Gemini (${esc(analysis.model)})` : t.rules}</p>`;
  }

  async function load(force = false) {
    const box = mount();
    if (!box || !isDriver() || (loading && !force)) return;
    loading = true;
    if (!box.innerHTML || force) box.innerHTML = header(TEXT[lang]) + `<p class="fine-print">${TEXT[lang].loading}</p>`;
    try {
      const point = await position();
      const params = new URLSearchParams({ lang });
      if (point) { params.set("lat", point.lat.toFixed(5)); params.set("lng", point.lng.toFixed(5)); }
      const data = await window.GoRide.api(`/api/driver/hotspots?${params}`);
      render(box, data);
    } catch (error) {
      box.innerHTML = header(TEXT[lang]) + `<p class="fine-print">${TEXT[lang].error} ${esc(error.message || "")}</p>`;
    } finally {
      loading = false;
    }
  }

  function tick() {
    if (isDriver()) load();
  }

  // Start when the driver view is shown, then refresh every two minutes while it stays open.
  document.addEventListener("click", event => {
    if (event.target.closest?.('.role-tab[data-view="driver"]')) setTimeout(tick, 300);
  });
  window.addEventListener("load", () => {
    setTimeout(tick, 1500);
    timer = setInterval(tick, REFRESH_MS);
  });
  window.GoRideHotspots = { load, stop: () => clearInterval(timer) };
})();
