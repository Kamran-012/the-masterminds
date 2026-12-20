"use strict";
/* Plays the chosen greeting each time the team phone reports it answered a call (POST /api/voice/ring). */
(() => {
  const $ = id => document.getElementById(id);
  const audio = new Audio();
  audio.volume = 1;
  let lastSeen = null;
  let timer = null;
  const log = line => { $("log").textContent = new Date().toLocaleTimeString() + "  " + line + "\n" + $("log").textContent; };

  $("file").addEventListener("change", () => {
    const f = $("file").files[0];
    if (f) { audio.src = URL.createObjectURL(f); log("Greeting chosen: " + f.name); }
  });
  $("test").addEventListener("click", () => {
    if (!audio.src) return log("Choose the greeting file first.");
    audio.currentTime = 0; audio.play().catch(e => log("Couldn't play: " + e.message));
  });

  async function poll() {
    try {
      const r = await fetch("/api/voice/ring", { cache: "no-store" });
      const d = await r.json();
      if (d.at && d.at !== lastSeen) {
        const first = lastSeen === null;
        lastSeen = d.at;
        // Only rings that happen after you press Start, and only fresh ones (within 20 seconds).
        if (!first && Date.parse(d.now) - Date.parse(d.at) < 20000) {
          log("Call answered. Playing the greeting.");
          audio.currentTime = 0;
          audio.play().catch(e => log("Couldn't play: " + e.message));
        }
      }
    } catch (e) {
      log("Couldn't reach GoRide, still trying.");
    }
  }

  $("start").addEventListener("click", async () => {
    if (!audio.src) return log("Choose the greeting file first.");
    // A click lets the browser play sound later without another click.
    audio.muted = true;
    try { await audio.play(); } catch {}
    audio.pause(); audio.muted = false; audio.currentTime = 0;
    if (timer) clearInterval(timer);
    lastSeen = null;
    await poll();
    timer = setInterval(poll, 1000);
    $("status").textContent = "Listening. Keep this tab open.";
    log("Listening for calls.");
  });
})();
