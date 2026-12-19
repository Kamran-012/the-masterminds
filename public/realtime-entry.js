import { createRealtimeClient } from "@neon/realtime/client";

const root = document.getElementById("gorideRealtimeDemo");
let client;
let subscription;
let renewalTimer;
let stopped = false;

function setStatus(message, state = "neutral") {
  const node = document.getElementById("gorideRealtimeStatus");
  if (node) {
    node.textContent = message;
    node.dataset.state = state;
  }
}

function renderRows(rows) {
  const list = document.getElementById("gorideRealtimeRows");
  if (!list) return;
  list.replaceChildren();
  for (const row of rows || []) {
    const item = document.createElement("li");
    const message = document.createElement("span");
    const time = document.createElement("time");
    message.textContent = row.message;
    time.textContent = row.created_at instanceof Date
      ? row.created_at.toLocaleTimeString()
      : new Date(row.created_at).toLocaleTimeString();
    item.append(message, time);
    list.append(item);
  }
}

async function fetchSealedQuery() {
  return window.GoRide.api("/api/realtime/demo/sealed");
}

function stopSubscription() {
  stopped = true;
  clearTimeout(renewalTimer);
  subscription?.unsubscribe();
  client?.close();
}

async function startSubscription() {
  if (stopped || !window.GoRide?.getSession()) return;
  try {
    const config = await window.GoRide.api("/api/realtime/config");
    client = createRealtimeClient({ url: config.url });
    const sealed = await fetchSealedQuery();
    subscription = client.subscribe(sealed);
    subscription.onChange(snapshot => {
      renderRows(snapshot.data);
      if (snapshot.status === "live") setStatus("Live · receiving committed database changes", "live");
      else if (snapshot.status === "connecting") setStatus("Connecting to Neon Realtime…");
      else if (snapshot.status === "stale") setStatus("Refreshing live subscription…");
      else if (snapshot.status === "error") setStatus("Live updates stopped. Reload after checking the connection.", "error");
      else if (snapshot.status === "closed") setStatus("Live subscription closed.");
    });
    subscription.onStateChange(state => {
      if (state.status === "error") setStatus("Live updates stopped. Reload after checking the connection.", "error");
    });
    scheduleRenewal(sealed.expiresAt);
  } catch (error) {
    setStatus(error.message || "Could not start live updates.", "error");
  }
}

function scheduleRenewal(expiresAt) {
  clearTimeout(renewalTimer);
  if (stopped) return;
  renewalTimer = setTimeout(async () => {
    try {
      const next = await fetchSealedQuery();
      await subscription.renew(next);
      scheduleRenewal(next.expiresAt);
    } catch {
      // An errored subscription is final; a page reload creates a fresh client.
      setStatus("Live subscription expired. Reload to reconnect.", "error");
    }
  }, Math.max(1000, expiresAt - Date.now() - 10000));
}

async function sendTestEvent() {
  const button = document.getElementById("gorideRealtimeTest");
  if (!button) return;
  button.disabled = true;
  try {
    const result = await window.GoRide.api("/api/realtime/demo/events", {
      method: "POST",
      body: { message: "Realtime test " + new Date().toISOString() }
    });
    setStatus("Committed event " + result.id + " · waiting for the live subscriber…", "live");
    if (result.txid && subscription?.awaitTxId) await subscription.awaitTxId(result.txid, 10000);
  } catch (error) {
    setStatus(error.message || "Could not insert the test event.", "error");
  } finally {
    button.disabled = false;
  }
}

if (root) {
  const testButton = document.getElementById("gorideRealtimeTest");
  testButton?.addEventListener("click", sendTestEvent);
  window.addEventListener("goride:authenticated", event => {
    if (testButton) testButton.hidden = event.detail?.role !== "admin";
    startSubscription();
  });
  window.addEventListener("pagehide", stopSubscription, { once: true });
  window.addEventListener("beforeunload", stopSubscription, { once: true });
  if (window.GoRide?.getSession()) {
    if (testButton) testButton.hidden = window.GoRide.getSession().role !== "admin";
    startSubscription();
  }
}
