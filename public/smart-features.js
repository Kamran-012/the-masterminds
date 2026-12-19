/* GoRide smart features. Matching helper is prepared for a real dispatch API;
   the current localStorage prototype does not perform cross-device dispatch. */
(() => {
  const $ = id => document.getElementById(id);
  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));

  // Reusable dispatch ranking: verified + online first, then the optional
  // nighttime female-driver preference, rating, and finally distance.
  window.GoRideMatching = {
    rankDriversForRide(ride, drivers, now = new Date()) {
      const hour = now.getHours();
      const applyPreference = !!ride?.requestedFemaleDriver && (hour >= 18 || hour < 6);
      const eligible = (Array.isArray(drivers) ? drivers : []).filter(d =>
        d && d.status === "approved" && d.online === true
      );
      const distance = d => {
        if (Number.isFinite(Number(d.distanceKm))) return Number(d.distanceKm);
        const values = [ride?.pickupLat, ride?.pickupLng, d.lat, d.lng].map(Number);
        if (!values.every(Number.isFinite)) return Number.POSITIVE_INFINITY;
        const [lat1, lon1, lat2, lon2] = values.map(v => v * Math.PI / 180);
        const dLat = lat2 - lat1, dLon = lon2 - lon1;
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
        return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
      };
      const rating = d => Number.isFinite(Number(d.averageRating)) ? Number(d.averageRating) : 0;
      return eligible.sort((a,b) => {
        if (applyPreference) {
          const af = a.gender === "female" ? 1 : 0;
          const bf = b.gender === "female" ? 1 : 0;
          if (af !== bf) return bf - af;
        }
        if (rating(a) !== rating(b)) return rating(b) - rating(a);
        return distance(a) - distance(b);
      });
    }
  };

  function addInsightsPanel() {
    const driverView = $("driverView");
    const grid = driverView?.querySelector(".content-grid");
    if (!grid || $("driverInsightsPanel")) return;
    const panel = document.createElement("section");
    panel.id = "driverInsightsPanel";
    panel.className = "panel";
    panel.style.marginTop = "18px";
    panel.innerHTML = `
      <div class="panel-heading"><div><p class="eyebrow">SMART DRIVER TOOLS</p><h2>Demand insights</h2></div><span class="round-icon">✦</span></div>
      <div class="notice"><strong>Preview mode</strong><span>Subscription billing and live city-wide supply data are not connected yet. Use fictional aggregate counts and your private test token. Never share the token.</span></div>
      <label class="field-label" for="insightAccessToken">Private insights access token</label>
      <input id="insightAccessToken" type="password" autocomplete="off" placeholder="Enter your private test token" style="width:100%;padding:12px;border:1px solid #dce2ea;border-radius:9px">
      <label class="field-label" for="insightZone">Area / zone name</label>
      <input id="insightZone" maxlength="60" placeholder="e.g. Traffic Chowk" style="width:100%;padding:12px;border:1px solid #dce2ea;border-radius:9px">
      <div class="form-row">
        <div><label class="field-label" for="insightDemand">Pending ride requests</label><input id="insightDemand" type="number" min="0" max="500" value="8" style="width:100%;padding:12px;border:1px solid #dce2ea;border-radius:9px"></div>
        <div><label class="field-label" for="insightDrivers">Verified online drivers</label><input id="insightDrivers" type="number" min="0" max="500" value="3" style="width:100%;padding:12px;border:1px solid #dce2ea;border-radius:9px"></div>
      </div>
      <button id="analyzeDemand" class="primary-btn" type="button" style="margin-top:14px">Analyze area with Gemini</button>
      <p id="insightStatus" class="fine-print" aria-live="polite">Only area labels and aggregate counts are sent. No names, phone numbers, exact GPS coordinates or chat messages.</p>
      <div id="insightResult" class="status-box" aria-live="polite">Add sample counts and run an analysis when the secure Worker endpoint is configured.</div>`;
    grid.after(panel);
    $("analyzeDemand").addEventListener("click", async () => {
      const zone = $("insightZone").value.trim();
      const demand = Number($("insightDemand").value);
      const availableDrivers = Number($("insightDrivers").value);
      if (!zone || !Number.isInteger(demand) || !Number.isInteger(availableDrivers) || demand < 0 || availableDrivers < 0 || demand > 500 || availableDrivers > 500) {
        $("insightStatus").textContent = "Enter an area name and whole-number counts from 0 to 500.";
        return;
      }
      $("analyzeDemand").disabled = true;
      $("insightStatus").textContent = "Requesting an aggregate-only analysis…";
      $("insightResult").textContent = "Analyzing…";
      try {
        const response = await fetch("/api/driver-insights", {
          method: "POST",
          headers: {"Content-Type":"application/json","Authorization":"Bearer " + $("insightAccessToken").value},
          body: JSON.stringify({zones:[{zone,demand,availableDrivers}]})
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
        $("insightResult").textContent = data.insights || "No insight text returned.";
        $("insightStatus").textContent = "Gemini analysis complete. Treat recommendations as estimates, not guaranteed earnings.";
      } catch (error) {
        $("insightStatus").textContent = error.message + " The Gemini Worker and server-side API secret may not be configured.";
        $("insightResult").textContent = "No analysis available.";
      } finally {
        $("analyzeDemand").disabled = false;
      }
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", addInsightsPanel);
  else addInsightsPanel();
})();
