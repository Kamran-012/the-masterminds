/* Rider routine offers: shortly before a rider's usual trip, offer to book it as a shared ride.
 * Reads GET /api/rider/routine-offer (lib/rider-routines.js). Works while GoRide is open, like ride alerts. */
(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const esc = value => (window.GoRide?.escapeHTML ? window.GoRide.escapeHTML(value) : String(value ?? ""));
  const CHECK_MS = 3 * 60000;
  const OFF_KEY = "goride.routineOffers";        // "off" stops these suggestions on this device
  const SEEN_KEY = "goride.routineOfferSeen";    // routine id + day already shown or dismissed
  let card = null;
  let current = null;
  let busy = false;

  const store = {
    get(key) { try { return localStorage.getItem(key); } catch { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch {} }
  };
  const today = () => new Date().toISOString().slice(0, 10);
  const seenKey = offer => `${offer.routine.id}|${today()}`;

  function riderView() {
    const role = window.GoRide?.getSession?.()?.role;
    return ["passenger", "driver"].includes(role) && $("passengerView")?.classList.contains("active");
  }

  function mount() {
    if (card) return card;
    const view = $("passengerView");
    if (!view) return null;
    card = document.createElement("section");
    card.id = "routineOffer";
    card.className = "panel routine-offer";
    card.hidden = true;
    card.setAttribute("aria-live", "polite");
    card.setAttribute("aria-label", "Your usual ride");
    view.prepend(card);
    card.addEventListener("click", event => {
      const action = event.target.closest("[data-routine-action]")?.dataset.routineAction;
      if (!action || !current) return;
      if (action === "book") book(current);
      if (action === "later") { store.set(SEEN_KEY, seenKey(current)); hide(); }
      if (action === "stop") { store.set(OFF_KEY, "off"); hide(); }
    });
    return card;
  }

  function hide() {
    if (card) card.hidden = true;
    current = null;
  }

  function show(data) {
    const offer = data.offer;
    const box = mount();
    if (!box) return;
    current = offer;
    const shared = offer.kind !== "usual_trip";
    box.innerHTML = `
      <div class="routine-head"><strong>${shared ? "Share your usual ride?" : "Your usual ride"}</strong>
        ${offer.demo ? '<span class="routine-tag">Sample</span>' : ""}</div>
      <p>${esc(offer.message)}</p>
      <p class="fine-print">${esc(offer.routine.from.name)} → ${esc(offer.routine.to.name)} · usually ${esc(offer.routine.usualTime)} · ${esc(offer.routine.trips)} trips on ${esc(offer.routine.days)} days</p>
      ${data.note ? `<p class="fine-print">${esc(data.note)}</p>` : ""}
      <div class="button-row">
        <button type="button" class="primary-btn" data-routine-action="book">${shared ? "Book shared ride" : "Book this ride"}</button>
        <button type="button" class="secondary-btn" data-routine-action="later">Not today</button>
      </div>
      <button type="button" class="text-btn routine-stop" data-routine-action="stop">Stop usual-ride suggestions</button>`;
    box.hidden = false;
    notify();
  }

  // Lock screens get a generic line only, like the other ride alerts.
  async function notify() {
    if (store.get("goride-ride-alerts") !== "on" || !window.Notification || Notification.permission !== "granted") return;
    const options = { body: "A ride for your usual trip is available. Open GoRide to book.", tag: "goride-routine" };
    try {
      const worker = await navigator.serviceWorker?.getRegistration();
      if (worker?.active && worker.showNotification) await worker.showNotification("GoRide", options);
      else new Notification("GoRide", options);
    } catch { /* The in-app card still shows. */ }
  }

  // Fill the normal booking form. The rider still reviews the fare and confirms.
  function book(offer) {
    const { pickup, destination, vehicle, note } = offer.booking;
    window.GoRide.setStop("pickup", pickup, false);
    window.GoRide.setStop("destination", destination, false);
    const select = $("vehicleType");
    if (select) {
      select.value = vehicle === "Auto / E-rickshaw" ? "Auto" : vehicle;
      select.dispatchEvent(new Event("change"));
    }
    const noteField = $("pickupNote");
    if (noteField && note && !noteField.value.trim()) noteField.value = note;
    window.dispatchEvent(new Event("goride:route-preview"));
    store.set(SEEN_KEY, seenKey(offer));
    hide();
  }

  async function check() {
    if (busy || !riderView() || store.get(OFF_KEY) === "off") return;
    busy = true;
    try {
      const data = await window.GoRide.api("/api/rider/routine-offer");
      if (!data?.offer || store.get(SEEN_KEY) === seenKey(data.offer)) return;
      if (current && current.routine.id === data.offer.routine.id) return;
      show(data);
    } catch { /* Suggestions are optional; booking works without them. */ } finally {
      busy = false;
    }
  }

  document.addEventListener("click", event => {
    if (event.target.closest?.('.role-tab[data-view="passenger"]')) setTimeout(check, 300);
  });
  window.addEventListener("load", () => {
    setTimeout(check, 2500);
    setInterval(check, CHECK_MS);
  });
  window.GoRideRoutines = { check, reset: () => { store.set(OFF_KEY, "on"); store.set(SEEN_KEY, ""); } };
})();
