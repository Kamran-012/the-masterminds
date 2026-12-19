/* Admin-only console. Data access is enforced again by the server.
 * Layout: today's numbers, revenue and ride charts, then the two queues that
 * need an admin (drivers to approve, riders waiting for a driver), then all records. */
(() => {
  const $ = id => document.getElementById(id);
  if (!document.body.classList.contains("admin-page")) return;
  const state = { section: "users", page: 1, limit: 50, query: "", status: "", total: 0, busy: false, range: 14, trends: null };
  const money = value => "NPR " + Math.round(Number(value || 0)).toLocaleString("en-IN");
  const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const date = value => value ? new Date(value).toLocaleString() : "—";
  const minutesSince = value => Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 60000));
  const ago = value => {
    if (!value) return "";
    const minutes = minutesSince(value);
    if (minutes < 1) return "just now";
    if (minutes < 60) return minutes + " min ago";
    const hours = Math.round(minutes / 60);
    return hours < 24 ? hours + " h ago" : new Date(value).toLocaleDateString();
  };
  const words = value => String(value || "").replaceAll("_", " ");
  const initials = name => String(name || "?").trim().split(/\s+/).slice(0, 2).map(part => part[0] || "").join("").toUpperCase() || "?";
  const reduceMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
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

  /* Numbers count up to their new value instead of jumping. */
  function animateNumber(node, to, format = n => Math.round(n).toLocaleString()) {
    if (!node) return;
    const target = Number(to || 0);
    const first = !node.dataset.ready;
    const from = first ? 0 : Number(node.dataset.value || 0);
    node.dataset.value = String(target); node.dataset.ready = "1";
    node.classList.remove("is-loading");
    if ((!first && from === target) || reduceMotion()) { node.textContent = format(target); return; }
    if (!first) { node.classList.remove("bump"); void node.offsetWidth; node.classList.add("bump"); }
    const token = (node._countToken || 0) + 1; node._countToken = token;
    const started = performance.now(), duration = first ? 1000 : 600;
    const tick = now => {
      if (node._countToken !== token) return;
      const p = Math.min(1, (now - started) / duration), eased = 1 - Math.pow(1 - p, 3);
      node.textContent = format(from + (target - from) * eased);
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  function greet() {
    const hour = new Date().getHours();
    $("admGreeting").textContent = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
    $("admToday").textContent = new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) + " · here is what is happening across GoRide.";
  }

  /* ------------------------------------------------------- today's numbers */
  function renderSummary(s) {
    const r = s.rides || {}, a = s.applications || {};
    const toApprove = Number(a.pending || 0) + Number(a.under_review || 0);
    const waiting = Number(r.searching || 0);
    animateNumber($("opsPendingApps"), toApprove);
    $("opsAppBreakdown").textContent = toApprove ? "Waiting for your decision" : "Nothing to approve";
    animateNumber($("opsSearching"), waiting);
    $("opsRideBreakdown").textContent = waiting ? "No driver has taken these yet" : "Nobody is waiting";
    animateNumber($("opsActiveRides"), Number(r.active || 0));
    $("opsOnlineDrivers").textContent = Number(s.onlineDrivers || 0).toLocaleString() + " drivers online now";
    animateNumber($("opsCompletedRides"), Number(r.completed || 0));
    $("opsFare").textContent = money(s.completedFare) + " in fares · " + money(s.commission) + " commission";
    document.querySelector('a[href="#adminApprovals"]')?.classList.toggle("has-items", toApprove > 0);
    document.querySelector('a[href="#adminWaiting"]')?.classList.toggle("has-items", waiting > 0);
  }
  function setCount(id, value) {
    const node = $(id);
    const changed = node.textContent !== String(value);
    node.textContent = String(value);
    node.classList.toggle("has-items", value > 0);
    if (changed && value > 0 && !reduceMotion()) { node.style.animation = "none"; void node.offsetWidth; node.style.animation = ""; }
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
    setCount("approvalCount", rows.length);
    $("approvalList").innerHTML = rows.length ? rows.map((x, i) =>
      '<article class="admin-item" style="--i:'+Math.min(i, 8)+'"><div class="admin-item-main"><span class="adm-avatar" aria-hidden="true">'+esc(initials(x.name))+'</span><div><strong>'+esc(x.name)+'</strong>'+
      '<span>'+esc(x.phone)+' · applied '+esc(ago(x.created_at))+'</span>'+
      '<div class="adm-chips"><span class="adm-chip">'+esc(x.vehicle)+'</span><span class="adm-chip'+(x.vehicle_number ? "" : " is-warn")+'">'+esc(x.vehicle_number || "No number plate")+'</span>'+
      (x.vehicle_model || x.vehicle_color ? '<span class="adm-chip">'+esc([x.vehicle_model, x.vehicle_color].filter(Boolean).join(", "))+'</span>' : "")+
      '<span class="adm-chip'+(x.license ? "" : " is-warn")+'">Licence: '+esc(x.license || "not given")+'</span>'+
      (x.status === "under_review" ? '<span class="adm-chip">Being checked</span>' : "")+'</div></div></div>'+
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
    setCount("waitingCount", Number(data.total || rows.length));
    $("waitingList").innerHTML = rows.length ? rows.map((x, i) =>
      '<article class="admin-item" style="--i:'+Math.min(i, 8)+'"><div class="admin-item-main"><span class="adm-avatar is-route" aria-hidden="true"><svg class="icon" aria-hidden="true"><use href="#i-road"/></svg></span><div><strong>'+esc(x.pickup)+' → '+esc(x.destination)+'</strong>'+
      '<span>Rider: '+esc(x.passenger_phone || "unknown")+'</span>'+
      '<div class="adm-chips"><span class="adm-chip">'+esc(x.vehicle)+'</span><span class="adm-chip">'+esc(money(x.fare))+'</span><span class="adm-chip">'+esc(x.payment)+'</span>'+
      '<span class="adm-chip'+(minutesSince(x.created_at) >= 5 ? " is-warn" : "")+'">asked '+esc(ago(x.created_at))+'</span></div></div></div>'+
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

  /* ------------------------------------------------- revenue and ride charts */
  const charts = {
    revenue: {
      el: () => $("revenueChart"), table: () => $("revenueTable"),
      keys: [
        { key: "driverEarning", label: "Driver earnings", color: "var(--adm-s-earning)" },
        { key: "commission", label: "GoRide commission", color: "var(--adm-s-commission)" }
      ],
      totalLabel: "Gross fares", format: money, axis: v => compact.format(v), average: true,
      emptyText: "No completed trips in this period", noun: "revenue"
    },
    rides: {
      el: () => $("rideChart"), table: () => $("rideTable"),
      keys: [
        { key: "completed", label: "Completed", color: "var(--adm-s-completed)" },
        { key: "open", label: "Still open", color: "var(--adm-s-open)" },
        { key: "cancelled", label: "Cancelled or declined", color: "var(--adm-s-cancelled)" }
      ],
      totalLabel: "Requests", format: v => Number(v).toLocaleString(), axis: v => compact.format(v), integer: true,
      emptyText: "No ride requests in this period", noun: "ride requests"
    }
  };
  const parseDay = day => { const [y, m, d] = day.split("-").map(Number); return new Date(y, m - 1, d); };
  const dayLabel = (day, long) => {
    const value = parseDay(day), today = new Date();
    if (value.toDateString() === today.toDateString()) return "Today";
    return value.toLocaleDateString(undefined, long ? { weekday: "short", day: "numeric", month: "short" } : { day: "numeric", month: "short" });
  };
  function niceStep(raw, integer) {
    if (raw <= 0) return 1;
    const exp = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / exp;
    const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * exp;
    return integer ? Math.max(1, Math.ceil(step)) : step;
  }
  function barPath(x, y, w, h, r) {
    if (h <= 0) return "";
    r = Math.min(r, w / 2, h);
    return "M"+x+","+(y + h)+"V"+(y + r)+"Q"+x+","+y+" "+(x + r)+","+y+"H"+(x + w - r)+"Q"+(x + w)+","+y+" "+(x + w)+","+(y + r)+"V"+(y + h)+"Z";
  }

  function renderChart(cfg, data, animate) {
    const el = cfg.el();
    if (!el) return;
    const width = Math.max(260, el.clientWidth), height = el.clientHeight || 260;
    const m = { t: 12, r: cfg.average ? 58 : 8, b: 26, l: 46 };
    const plotW = width - m.l - m.r, plotH = height - m.t - m.b;
    const totals = data.map(d => cfg.keys.reduce((sum, k) => sum + Number(d[k.key] || 0), 0));
    const max = Math.max(0, ...totals);
    const step = niceStep(max / 4, cfg.integer);
    const top = Math.max(step, Math.ceil(max / step) * step);
    const y = v => m.t + plotH - (v / top) * plotH;
    const band = plotW / Math.max(1, data.length);
    const barW = Math.max(2, Math.min(34, band * (data.length > 40 ? 0.7 : 0.6)));
    const labelEvery = Math.max(1, Math.ceil(data.length / (width < 520 ? 4 : 7)));

    let grid = "", axis = "";
    for (let v = 0; v <= top + step / 2; v += step) {
      grid += '<line x1="'+m.l+'" x2="'+(width - m.r)+'" y1="'+y(v)+'" y2="'+y(v)+'"'+(v === 0 ? ' class="base"' : "")+'/>';
      axis += '<text x="'+(m.l - 8)+'" y="'+(y(v) + 4)+'" text-anchor="end">'+esc(cfg.axis(v))+'</text>';
    }
    let cols = "";
    data.forEach((d, i) => {
      const cx = m.l + band * i + band / 2, x = cx - barW / 2;
      let base = m.t + plotH, segments = "";
      const nonZero = cfg.keys.filter(k => Number(d[k.key]) > 0);
      nonZero.forEach((k, n) => {
        const h = (Number(d[k.key]) / top) * plotH;
        const isTop = n === nonZero.length - 1;
        const gap = isTop || h < 4 ? 0 : 2; // 2px surface gap between stacked segments
        const segH = Math.max(1, h - gap), segY = base - h + gap;
        segments += isTop
          ? '<path d="'+barPath(x, base - h, barW, h, 4)+'" fill="'+k.color+'"/>'
          : '<rect x="'+x+'" y="'+segY+'" width="'+barW+'" height="'+segH+'" fill="'+k.color+'"/>';
        base -= h;
      });
      cols += '<rect class="hover-band" data-band="'+i+'" x="'+(m.l + band * i)+'" y="'+m.t+'" width="'+band+'" height="'+plotH+'" rx="6"/>';
      cols += '<g class="col" data-col="'+i+'"><g class="bar" style="--i:'+i+'">'+segments+'</g></g>';
      if ((data.length - 1 - i) % labelEvery === 0) axis += '<text x="'+cx+'" y="'+(height - 6)+'" text-anchor="middle">'+esc(dayLabel(d.day))+'</text>';
    });
    let avg = "";
    if (cfg.average && max > 0) {
      const mean = totals.reduce((a, b) => a + b, 0) / totals.length;
      avg = '<line class="avg-line" x1="'+m.l+'" x2="'+(width - m.r)+'" y1="'+y(mean)+'" y2="'+y(mean)+'"/>'+
        '<text class="avg-label" x="'+(width - m.r + 6)+'" y="'+(y(mean) + 4)+'" text-anchor="start">avg '+esc(compact.format(Math.round(mean)))+'</text>';
    }
    const hits = data.map((_, i) => '<rect class="hit" data-hit="'+i+'" x="'+(m.l + band * i)+'" y="'+m.t+'" width="'+band+'" height="'+(plotH + m.b)+'"/>').join("");
    const sum = totals.reduce((a, b) => a + b, 0);
    el.setAttribute("role", "img");
    el.setAttribute("tabindex", "0");
    el.setAttribute("aria-label", cfg.totalLabel + " over the last " + data.length + " days: " + cfg.format(sum) + ". Use the left and right arrow keys to read each day, or open View as table.");
    el.innerHTML = '<svg viewBox="0 0 '+width+' '+height+'" preserveAspectRatio="none" aria-hidden="true"><g class="grid">'+grid+'</g>'+cols+avg+'<g class="axis">'+axis+'</g>'+hits+'</svg>'+
      (max === 0 ? '<div class="adm-chart-empty"><span>'+esc(cfg.emptyText)+'</span></div>' : "")+
      '<div class="adm-tip" role="presentation"></div>';
    el.classList.remove("is-animating", "has-focus");
    if (animate && !reduceMotion()) { void el.offsetWidth; el.classList.add("is-animating"); clearTimeout(el._animTimer); el._animTimer = setTimeout(() => el.classList.remove("is-animating"), 700 + data.length * 22); }

    const tip = el.querySelector(".adm-tip");
    const show = i => {
      if (i < 0 || i >= data.length) return hide();
      el._active = i;
      const d = data[i];
      el.classList.add("has-focus");
      el.querySelectorAll(".col").forEach(c => c.classList.toggle("is-active", Number(c.dataset.col) === i));
      el.querySelectorAll(".hover-band").forEach(b => b.classList.toggle("is-active", Number(b.dataset.band) === i));
      tip.innerHTML = '<b>'+esc(dayLabel(d.day, true))+'</b>'+cfg.keys.slice().reverse().map(k =>
        '<div><span><i style="--c:'+k.color+'"></i>'+esc(k.label)+'</span><strong>'+esc(cfg.format(d[k.key]))+'</strong></div>').join("")+
        '<div class="total"><span>'+esc(cfg.totalLabel)+'</span><strong>'+esc(cfg.format(totals[i]))+'</strong></div>';
      tip.classList.add("show");
      const scale = el.clientWidth / width;
      const cx = (m.l + band * i + band / 2) * scale;
      const tw = tip.offsetWidth;
      const left = cx + 14 + tw > el.clientWidth ? cx - 14 - tw : cx + 14;
      tip.style.transform = "";
      tip.style.left = Math.max(0, left) + "px";
      tip.style.top = Math.max(0, Math.min(y(totals[i]) * (el.clientHeight / height) - 20, el.clientHeight - tip.offsetHeight - 30)) + "px";
    };
    const hide = () => {
      el._active = -1;
      el.classList.remove("has-focus");
      el.querySelectorAll(".is-active").forEach(n => n.classList.remove("is-active"));
      tip.classList.remove("show");
    };
    el.onpointermove = event => { const hit = event.target.closest?.("[data-hit]"); if (hit) show(Number(hit.dataset.hit)); };
    el.onpointerleave = hide;
    el.onblur = hide;
    el.onkeydown = event => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End", "Escape"].includes(event.key)) return;
      event.preventDefault();
      if (event.key === "Escape") return hide();
      const current = el._active >= 0 ? el._active : data.length;
      const next = event.key === "Home" ? 0 : event.key === "End" ? data.length - 1 : current + (event.key === "ArrowLeft" ? -1 : 1);
      show(Math.max(0, Math.min(data.length - 1, next)));
    };
    el._active = -1;

    const table = cfg.table();
    if (table) table.innerHTML = '<table><thead><tr><th>Day</th>'+cfg.keys.map(k => '<th>'+esc(k.label)+'</th>').join("")+'<th>'+esc(cfg.totalLabel)+'</th></tr></thead><tbody>'+
      data.slice().reverse().map((d, ri) => '<tr><td>'+esc(dayLabel(d.day, true))+'</td>'+cfg.keys.map(k => '<td>'+esc(cfg.format(d[k.key]))+'</td>').join("")+'<td><strong>'+esc(cfg.format(totals[data.length - 1 - ri]))+'</strong></td></tr>').join("")+'</tbody></table>';
  }

  function renderTrends(animate) {
    const data = state.trends || [];
    const fare = data.reduce((a, d) => a + d.fare, 0), commission = data.reduce((a, d) => a + d.commission, 0);
    const requested = data.reduce((a, d) => a + d.requested, 0), completed = data.reduce((a, d) => a + d.completed, 0);
    animateNumber($("admRevTotal"), fare, money);
    animateNumber($("admRevCommission"), commission, money);
    animateNumber($("admRevAvg"), data.length ? fare / data.length : 0, money);
    animateNumber($("admRideTotal"), requested);
    animateNumber($("admRideCompleted"), completed);
    animateNumber($("admRideRate"), requested ? (completed / requested) * 100 : 0, n => (requested ? Math.round(n) + "%" : "—"));
    renderChart(charts.revenue, data, animate);
    renderChart(charts.rides, data, animate);
  }
  async function loadTrends(animate) {
    const response = await fetch("/api/admin/trends?days=" + encodeURIComponent(state.range), { credentials:"same-origin", headers: { Accept: "application/json" } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not load the charts.");
    state.trends = Array.isArray(data.series) ? data.series : [];
    renderTrends(animate);
  }
  function chartError(error) {
    ["revenueChart", "rideChart"].forEach(id => {
      $(id).innerHTML = '<div class="adm-chart-empty" style="inset:0"><span>'+esc(error.message || "Charts are unavailable right now.")+'</span></div>';
    });
  }
  document.querySelectorAll("[data-range]").forEach(button => button.addEventListener("click", async () => {
    const range = Number(button.dataset.range);
    if (range === state.range) return;
    state.range = range;
    document.querySelectorAll("[data-range]").forEach(b => { const on = b === button; b.classList.toggle("active", on); b.setAttribute("aria-checked", String(on)); });
    try { await loadTrends(true); } catch (error) { chartError(error); }
  }));
  if ("ResizeObserver" in window) {
    let frame;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { if (state.trends) { renderChart(charts.revenue, state.trends, false); renderChart(charts.rides, state.trends, false); } });
    });
    ["revenueChart", "rideChart"].forEach(id => $(id) && observer.observe($(id)));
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
      body.innerHTML = rows.length ? rows.map(x => '<tr><td><strong>'+esc(x.name)+'</strong></td><td>'+esc(x.phone)+'<small>'+esc(x.email || "")+'</small></td><td><span class="application-status role-'+esc(x.role)+'">'+esc(roleLabel[x.role] || x.role)+'</span></td><td>'+esc(date(x.created_at))+'</td></tr>').join("") : '<tr><td colspan="4">Nobody matches.</td></tr>';
    } else if (state.section === "rides") {
      head.innerHTML = "<tr><th>Trip</th><th>People</th><th>Status</th><th>Fare</th><th>When</th></tr>";
      body.innerHTML = rows.length ? rows.map(x => '<tr><td><strong>'+esc(x.pickup)+'</strong><small>to '+esc(x.destination)+' · '+esc(x.vehicle)+'</small></td><td>'+esc(x.passenger_phone || "Rider unknown")+'<small>Driver: '+esc(x.driver_phone || "none yet")+'</small></td><td><span class="application-status ride-'+esc(x.status)+'">'+esc(rideLabel[x.status] || words(x.status))+'</span>'+(x.rating ? '<small>★ '+esc(x.rating)+'</small>' : "")+'</td><td>'+esc(money(x.fare))+'<small>'+esc(x.payment)+'</small></td><td>'+esc(date(x.created_at))+'</td></tr>').join("") : '<tr><td colspan="5">No rides match.</td></tr>';
    } else if (state.section === "applications") {
      head.innerHTML = "<tr><th>Driver</th><th>Vehicle</th><th>Status</th><th>Decision</th></tr>";
      body.innerHTML = rows.length ? rows.map(x => '<tr><td><strong>'+esc(x.name)+'</strong><small>'+esc(x.phone)+'</small></td><td>'+esc(x.vehicle)+'<small>'+esc(x.vehicle_number || "No number plate")+'</small><small>Licence: '+esc(x.license || "not given")+'</small></td><td><span class="application-status status-'+esc(x.status)+'">'+esc(appLabel[x.status] || words(x.status))+'</span><small>'+esc(x.admin_note || "")+'</small></td><td><div class="admin-item-actions">'+(x.status === "approved" ? "" : '<button class="secondary-btn" data-app-action="approved" data-app-id="'+esc(x.id)+'">Approve</button>')+(["rejected","suspended"].includes(x.status) ? "" : '<button class="secondary-btn" data-app-action="rejected" data-app-id="'+esc(x.id)+'">Reject</button>')+'</div></td></tr>').join("") : '<tr><td colspan="4">No driver applications match.</td></tr>';
      bindReview(body);
    } else {
      head.innerHTML = "<tr><th>What</th><th>Change</th><th>Note</th><th>When</th></tr>";
      body.innerHTML = rows.length ? rows.map(x => '<tr><td>'+esc(words(x.category))+'<small>'+esc(x.record_id)+'</small></td><td><span class="application-status">'+esc(words(x.action))+'</span></td><td>'+esc(x.note || "—")+'<small>By: '+esc(x.actor || "System")+'</small></td><td>'+esc(date(x.created_at))+'</td></tr>').join("") : '<tr><td colspan="4">No history yet.</td></tr>';
    }
    body.classList.remove("is-fresh"); void body.offsetWidth; body.classList.add("is-fresh");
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
      // Charts are extra: if they fail, the queues and records still load.
      await Promise.all([loadApprovals(), loadWaiting(), loadRecords(), loadTrends(!state.trends).catch(chartError)]);
      $("adminOpsUpdated").textContent = "Updated " + new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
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

  /* Highlight the top-bar link for the section on screen. */
  const navLinks = [...document.querySelectorAll(".adm-nav a")];
  if (navLinks.length && "IntersectionObserver" in window) {
    const seen = new Map();
    const spy = new IntersectionObserver(entries => {
      entries.forEach(entry => seen.set(entry.target.id, entry.isIntersecting ? entry.intersectionRatio : 0));
      const best = [...seen.entries()].sort((a, b) => b[1] - a[1])[0];
      if (best && best[1] > 0) navLinks.forEach(a => a.classList.toggle("active", a.getAttribute("href") === "#" + best[0]));
    }, { threshold: [0, .25, .5, .75, 1], rootMargin: "-70px 0px -30% 0px" });
    navLinks.forEach(a => { const target = document.querySelector(a.getAttribute("href")); if (target) spy.observe(target); });
  }

  let started = false, timer;
  function start() {
    if (started) return; started = true;
    greet();
    refreshAll();
    // Keep the two queues fresh while the page is open, without hammering the database.
    timer = setInterval(() => { if (document.visibilityState === "visible") refreshAll(); }, 30000);
  }
  window.addEventListener("goride:authenticated", e => { if (e.detail?.role === "admin") start(); });
  if (window.GoRide?.getSession?.()?.role === "admin") start();
  window.addEventListener("pagehide", () => clearInterval(timer));
})();
