/* Admin-only console. Data access is enforced again by the server.
 * Layout: today's numbers, then the two queues that need an admin
 * (drivers to approve, riders waiting for a driver), then all records. */
(() => {
  const $ = id => document.getElementById(id);
  if (!document.body.classList.contains("admin-page")) return;
  const state = { section: "users", page: 1, limit: 50, query: "", status: "", total: 0, busy: false };
  const money = value => "NPR " + Number(value || 0).toLocaleString("en-IN");
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const date = value => value ? new Date(value).toLocaleString() : "—";
  const ago = value => {
    if (!value) return "";
    const minutes = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 60000));
    if (minutes < 1) return "just now";
    if (minutes < 60) return minutes + " min ago";
    const hours = Math.round(minutes / 60);
    return hours < 24 ? hours + " h ago" : new Date(value).toLocaleDateString();
  };
  const words = value => String(value || "").replaceAll("_", " ");
  const statusOptions = {
    users: [["passenger","Riders"],["driver","Drivers"],["admin","Admins"]],
    rides: [["searching","Waiting for a driver"],["accepted","Driver on the way"],["arrived","Driver arrived"],["in_progress","On the trip"],["completed","Completed"],["cancelled","Cancelled"],["declined","Declined"]],
    applications: [["pending","Waiting for approval"],["under_review","Being checked"],["action_required","Asked for changes"],["approved","Approved"],["rejected","Rejected"],["suspended","Suspended"]],
    activity: []
  };
  const roleLabel = { passenger: "Rider", driver: "Driver", admin: "Admin" };
  const rideLabel = Object.fromEntries(statusOptions.rides);
  const appLabel = Object.fromEntries(statusOptions.applications);
  let searchTimer;

  async function overview(params) {
    const query = new URLSearchParams(Object.assign({ section: "users", page: "1", limit: "50", q: "", status: "" }, params));
    const response = await fetch("/api/admin/overview?" + query.toString(), { credentials:"same-origin", headers: { Accept: "application/json" } });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) throw new Error("Your session expired. Sign in again.");
    if (response.status === 403) throw new Error("This account is not allowed to see admin data.");
    if (!response.ok) throw new Error(data.error || "Could not load admin data.");
    return data;
  }
  async function send(path, method, body) {
    const response = await fetch(path, { method, credentials:"same-origin", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "That did not work. Please try again.");
    return data;
  }
  function setError(message) {
    const node = $("adminOpsError"); node.hidden = !message; node.textContent = message || "";
  }
  function empty(symbol, title, copy) {
    return '<div class="empty-state"><span class="empty-symbol">'+esc(symbol)+'</span><strong>'+esc(title)+'</strong><p>'+esc(copy)+'</p></div>';
  }

  /* ------------------------------------------------------- today's numbers */
  function renderSummary(s) {
    const r = s.rides || {}, a = s.applications || {};
    const toApprove = Number(a.pending || 0) + Number(a.under_review || 0);
    const waiting = Number(r.searching || 0);
    $("opsPendingApps").textContent = toApprove.toLocaleString();
    $("opsAppBreakdown").textContent = toApprove ? "Waiting for your decision" : "Nothing to approve";
    $("opsSearching").textContent = waiting.toLocaleString();
    $("opsRideBreakdown").textContent = waiting ? "No driver has taken these yet" : "Nobody is waiting";
    $("opsActiveRides").textContent = Number(r.active || 0).toLocaleString();
    $("opsOnlineDrivers").textContent = Number(s.onlineDrivers || 0).toLocaleString() + " drivers online now";
    $("opsCompletedRides").textContent = Number(r.completed || 0).toLocaleString();
    $("opsFare").textContent = money(s.completedFare) + " in fares · " + money(s.commission) + " commission";
    document.querySelector('a[href="#adminApprovals"]')?.classList.toggle("has-items", toApprove > 0);
    document.querySelector('a[href="#adminWaiting"]')?.classList.toggle("has-items", waiting > 0);
  }

  /* ------------------------------------------- queue 1: drivers to approve */
  async function loadApprovals() {
    const [pending, checking] = await Promise.all([
      overview({ section: "applications", status: "pending", limit: "100" }),
      overview({ section: "applications", status: "under_review", limit: "100" })
    ]);
    renderSummary(pending.summary || {});
    const rows = [...(pending.rows || []), ...(checking.rows || [])]
      .sort((x, y) => new Date(x.created_at || x.updated_at) - new Date(y.created_at || y.updated_at));
    $("approvalCount").textContent = String(rows.length);
    $("approvalList").innerHTML = rows.length ? rows.map(x =>
      '<article class="admin-item"><div class="admin-item-main"><strong>'+esc(x.name)+'</strong>'+
      '<span>'+esc(x.phone)+' · applied '+esc(ago(x.created_at))+'</span>'+
      '<span>'+esc(x.vehicle)+' '+esc(x.vehicle_number || "(no number plate)")+(x.vehicle_model || x.vehicle_color ? ' · '+esc([x.vehicle_model, x.vehicle_color].filter(Boolean).join(", ")) : "")+'</span>'+
      '<span>Licence: '+esc(x.license || "not given")+'</span></div>'+
      '<div class="admin-item-actions"><button type="button" class="primary-btn" data-app-action="approved" data-app-id="'+esc(x.id)+'">Approve</button>'+
      '<button type="button" class="secondary-btn" data-app-action="action_required" data-app-id="'+esc(x.id)+'">Ask for changes</button>'+
      '<button type="button" class="secondary-btn" data-app-action="rejected" data-app-id="'+esc(x.id)+'">Reject</button></div></article>'
    ).join("") : empty("✓", "No drivers waiting", "New driver applications show up here.");
    bindReview($("approvalList"));
  }
  function bindReview(root) {
    root.querySelectorAll("[data-app-action]").forEach(button => button.addEventListener("click", () => reviewApplication(button.dataset.appId, button.dataset.appAction, button)));
  }
  async function reviewApplication(id, status, button) {
    let note = "";
    if (["action_required","rejected"].includes(status)) {
      note = window.prompt(status === "rejected" ? "Why are you rejecting this driver? They will see this." : "What should the driver fix? They will see this.");
      if (note === null) return;
      note = note.trim();
      if (!note) { window.alert("Please write a short reason."); return; }
    }
    button.disabled = true;
    try {
      await send("/api/applications/" + encodeURIComponent(id), "PATCH", { status, note });
      await refreshAll();
    } catch (error) { window.alert(error.message || "Could not save the decision."); button.disabled = false; }
  }

  /* ------------------------------------ queue 2: riders waiting for a driver */
  async function loadWaiting() {
    const data = await overview({ section: "rides", status: "searching", limit: "50" });
    const rows = (data.rows || []).slice().sort((x, y) => new Date(x.created_at) - new Date(y.created_at));
    $("waitingCount").textContent = String(data.total || rows.length);
    $("waitingList").innerHTML = rows.length ? rows.map(x =>
      '<article class="admin-item"><div class="admin-item-main"><strong>'+esc(x.pickup)+' → '+esc(x.destination)+'</strong>'+
      '<span>'+esc(x.vehicle)+' · '+esc(money(x.fare))+' · '+esc(x.payment)+' · asked '+esc(ago(x.created_at))+'</span>'+
      '<span>Rider: '+esc(x.passenger_phone || "unknown")+'</span></div>'+
      '<div class="admin-item-actions"><button type="button" class="secondary-btn" data-find-driver="'+esc(x.id)+'">Find a driver</button></div>'+
      '<div class="admin-item-drivers" hidden></div></article>'
    ).join("") : empty("⌖", "Nobody is waiting", "Ride requests that no driver has taken yet show up here.");
    $("waitingList").querySelectorAll("[data-find-driver]").forEach(button => button.addEventListener("click", () => findDrivers(button.dataset.findDriver, button)));
  }
  async function findDrivers(rideId, button) {
    const box = button.closest(".admin-item").querySelector(".admin-item-drivers");
    box.hidden = false;
    box.innerHTML = '<p class="fine-print">Looking for nearby drivers…</p>';
    try {
      const data = await send("/api/admin/rides/" + encodeURIComponent(rideId) + "/candidates", "GET");
      if (data.status && data.status !== "searching") { box.innerHTML = '<p class="fine-print">A driver already took this ride.</p>'; return; }
      const list = data.candidates || [];
      box.innerHTML = list.length
        ? '<ul>'+list.slice(0, 5).map(c => '<li><span><strong>'+esc(c.name || "Driver")+'</strong> · '+esc(c.phone)+' · '+esc(c.distanceKm)+' km away</span><button type="button" class="primary-btn" data-assign="'+esc(c.phone)+'">Assign</button></li>').join("")+'</ul><p class="fine-print">Closest and best-rated drivers first.</p>'
        : '<p class="fine-print">No free, approved driver is online within 12 km right now.</p>';
      box.querySelectorAll("[data-assign]").forEach(assign => assign.addEventListener("click", async () => {
        box.querySelectorAll("[data-assign]").forEach(b => { b.disabled = true; });
        assign.textContent = "Assigning…";
        try {
          await send("/api/admin/rides/" + encodeURIComponent(rideId) + "/assign", "POST", { driverPhone: assign.dataset.assign });
          box.innerHTML = '<p class="fine-print">Assigned to ' + esc(assign.dataset.assign) + '. The driver can now pick up the rider.</p>';
          setTimeout(refreshAll, 1500);
        } catch (error) { box.innerHTML = '<div class="admin-ops-error">'+esc(error.message)+'</div>'; }
      }));
    } catch (error) { box.innerHTML = '<div class="admin-ops-error">'+esc(error.message)+'</div>'; }
  }

  /* -------------------------------------------------------- all records */
  function setFilters() {
    const select = $("adminOpsStatus"), options = statusOptions[state.section];
    select.innerHTML = '<option value="">Show all</option>' + options.map(([v,l]) => '<option value="'+esc(v)+'">'+esc(l)+'</option>').join("");
    select.value = state.status; select.disabled = options.length === 0;
  }
  function renderRows(rows) {
    const head = $("adminOpsHead"), body = $("adminOpsRows");
    if (state.section === "users") {
      head.innerHTML = "<tr><th>Name</th><th>Contact</th><th>Type</th><th>Joined</th></tr>";
      body.innerHTML = rows.length ? rows.map(x => '<tr><td><strong>'+esc(x.name)+'</strong></td><td>'+esc(x.phone)+'<small>'+esc(x.email || "")+'</small></td><td><span class="application-status">'+esc(roleLabel[x.role] || x.role)+'</span></td><td>'+esc(date(x.created_at))+'</td></tr>').join("") : '<tr><td colspan="4">Nobody matches.</td></tr>';
    } else if (state.section === "rides") {
      head.innerHTML = "<tr><th>Trip</th><th>People</th><th>Status</th><th>Fare</th><th>When</th></tr>";
      body.innerHTML = rows.length ? rows.map(x => '<tr><td><strong>'+esc(x.pickup)+'</strong><small>to '+esc(x.destination)+' · '+esc(x.vehicle)+'</small></td><td>'+esc(x.passenger_phone || "Rider unknown")+'<small>Driver: '+esc(x.driver_phone || "none yet")+'</small></td><td><span class="application-status">'+esc(rideLabel[x.status] || words(x.status))+'</span>'+(x.rating ? '<small>★ '+esc(x.rating)+'</small>' : "")+'</td><td>'+esc(money(x.fare))+'<small>'+esc(x.payment)+'</small></td><td>'+esc(date(x.created_at))+'</td></tr>').join("") : '<tr><td colspan="5">No rides match.</td></tr>';
    } else if (state.section === "applications") {
      head.innerHTML = "<tr><th>Driver</th><th>Vehicle</th><th>Status</th><th>Decision</th></tr>";
      body.innerHTML = rows.length ? rows.map(x => '<tr><td><strong>'+esc(x.name)+'</strong><small>'+esc(x.phone)+'</small></td><td>'+esc(x.vehicle)+'<small>'+esc(x.vehicle_number || "No number plate")+'</small><small>Licence: '+esc(x.license || "not given")+'</small></td><td><span class="application-status status-'+esc(x.status)+'">'+esc(appLabel[x.status] || words(x.status))+'</span><small>'+esc(x.admin_note || "")+'</small></td><td><div class="admin-item-actions">'+(x.status === "approved" ? "" : '<button class="secondary-btn" data-app-action="approved" data-app-id="'+esc(x.id)+'">Approve</button>')+(["rejected","suspended"].includes(x.status) ? "" : '<button class="secondary-btn" data-app-action="rejected" data-app-id="'+esc(x.id)+'">Reject</button>')+'</div></td></tr>').join("") : '<tr><td colspan="4">No driver applications match.</td></tr>';
      bindReview(body);
    } else {
      head.innerHTML = "<tr><th>What</th><th>Change</th><th>Note</th><th>When</th></tr>";
      body.innerHTML = rows.length ? rows.map(x => '<tr><td>'+esc(words(x.category))+'<small>'+esc(x.record_id)+'</small></td><td><span class="application-status">'+esc(words(x.action))+'</span></td><td>'+esc(x.note || "—")+'<small>By: '+esc(x.actor || "System")+'</small></td><td>'+esc(date(x.created_at))+'</td></tr>').join("") : '<tr><td colspan="4">No history yet.</td></tr>';
    }
  }
  async function loadRecords() {
    const data = await overview({ section: state.section, page: String(state.page), limit: String(state.limit), q: state.query, status: state.status });
    renderRows(data.rows || []);
    state.total = Number(data.total || 0);
    $("adminOpsCount").textContent = state.total.toLocaleString() + (state.total === 1 ? " record" : " records");
    const pages = Math.max(1, Math.ceil(state.total / state.limit));
    $("adminOpsPage").textContent = "Page " + state.page + " of " + pages;
    $("adminOpsPrev").disabled = state.page <= 1; $("adminOpsNext").disabled = state.page >= pages;
  }

  async function refreshAll() {
    if (state.busy) return; state.busy = true; setError("");
    $("adminOpsRefresh").disabled = true; $("adminOpsUpdated").textContent = "Refreshing…";
    try {
      await Promise.all([loadApprovals(), loadWaiting(), loadRecords()]);
      $("adminOpsUpdated").textContent = "Updated " + new Date().toLocaleTimeString();
    } catch (error) {
      setError(error.message || "Could not load admin data.");
      $("adminOpsUpdated").textContent = "Data unavailable";
    } finally { state.busy = false; $("adminOpsRefresh").disabled = false; }
  }
  async function reloadRecords() {
    $("adminOpsRows").innerHTML = '<tr><td colspan="5">Loading…</td></tr>';
    try { setError(""); await loadRecords(); }
    catch (error) { setError(error.message); $("adminOpsRows").innerHTML = '<tr><td colspan="5">Could not load records.</td></tr>'; }
  }
  function chooseSection(section, status = "") {
    state.section = section; state.page = 1; state.status = status;
    document.querySelectorAll("[data-ops-section]").forEach(b => b.classList.toggle("active", b.dataset.opsSection === section));
    setFilters(); reloadRecords();
  }

  $("adminOpsRefresh").addEventListener("click", refreshAll);
  $("adminOpsPrev").addEventListener("click", () => { state.page = Math.max(1, state.page - 1); reloadRecords(); });
  $("adminOpsNext").addEventListener("click", () => { state.page += 1; reloadRecords(); });
  $("adminOpsStatus").addEventListener("change", e => { state.status = e.target.value; state.page = 1; reloadRecords(); });
  $("adminOpsSearch").addEventListener("input", e => { state.query = e.target.value.trim(); state.page = 1; clearTimeout(searchTimer); searchTimer = setTimeout(reloadRecords, 250); });
  document.querySelectorAll("[data-ops-section]").forEach(b => b.addEventListener("click", () => chooseSection(b.dataset.opsSection)));
  document.querySelectorAll("[data-jump-section]").forEach(link => link.addEventListener("click", () => chooseSection(link.dataset.jumpSection, link.dataset.jumpStatus || "")));
  setFilters();

  let started = false, timer;
  function start() {
    if (started) return; started = true;
    refreshAll();
    // Keep the two queues fresh while the page is open, without hammering the database.
    timer = setInterval(() => { if (document.visibilityState === "visible") refreshAll(); }, 30000);
  }
  window.addEventListener("goride:authenticated", e => { if (e.detail?.role === "admin") start(); });
  if (window.GoRide?.getSession?.()?.role === "admin") start();
  window.addEventListener("pagehide", () => clearInterval(timer));
})();
