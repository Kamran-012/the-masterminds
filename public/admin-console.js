/* Admin-only console. Data access is enforced again by the server.
 * Layout: a headline that says who is waiting on the admin, the two queues
 * (drivers to approve, riders waiting for a driver), fare and ride charts, then all records. */
(() => {
  const $ = id => document.getElementById(id);
  if (!document.body.classList.contains("admin-page")) return;
  const state = { section: "users", page: 1, limit: 50, query: "", status: "", total: 0, busy: false, range: 14, trends: null, counted: false };
  const money = value => "NPR " + Math.round(Number(value || 0)).toLocaleString("en-IN");
  const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
  const nepal = { timeZone: "Asia/Kathmandu" };
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  // A phone number the admin can tap to call; plain text when there is none.
  const tel = (value, none) => value ? '<a href="tel:'+esc(value)+'">'+esc(value)+'</a>' : esc(none);
  const date = value => value ? new Date(value).toLocaleString("en-IN", { ...nepal, day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "–";
  const clock = value => new Date(value).toLocaleTimeString("en-IN", { ...nepal, hour: "numeric", minute: "2-digit" });
  const minutesSince = value => Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 60000));
  const ago = value => {
    if (!value) return "";
    const minutes = minutesSince(value);
    if (minutes < 1) return "just now";
    if (minutes < 60) return minutes + " min ago";
    const hours = Math.round(minutes / 60);
    return hours < 24 ? hours + " h ago" : "on " + new Date(value).toLocaleDateString("en-IN", { ...nepal, day: "numeric", month: "short" });
  };
  const words = value => String(value || "").replaceAll("_", " ");
  const plural = (n, one, many) => n === 1 ? one : many;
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
  const tone = { completed: "is-done", approved: "is-done", searching: "is-wait", pending: "is-wait", under_review: "is-wait", action_required: "is-wait",
    accepted: "is-moving", arrived: "is-moving", in_progress: "is-moving", cancelled: "is-stopped", declined: "is-stopped", rejected: "is-stopped", suspended: "is-stopped" };
  const statusTag = (status, label) => '<span class="desk-status '+(tone[status] || "")+'">'+esc(label)+'</span>';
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
  function empty(title, copy) {
    return '<div class="desk-empty"><strong>'+esc(title)+'</strong><p>'+esc(copy)+'</p></div>';
  }
  /* Let a handled card fold away before the list reloads, so the change is visible. */
  async function retire(node) {
    if (!node || reduceMotion()) return;
    node.style.maxHeight = node.offsetHeight + "px";
    node.classList.add("is-leaving");
    await new Promise(resolve => setTimeout(resolve, 400));
  }

  /* The page's one load moment: the numbers count up from zero the first time. */
  function countIn(node, to, format = n => Math.round(n).toLocaleString("en-IN")) {
    if (!node) return;
    const target = Number(to || 0);
    if (state.counted || reduceMotion() || target === 0) { node.textContent = format(target); return; }
    const started = performance.now(), duration = 900;
    const tick = now => {
      const p = Math.min(1, (now - started) / duration), eased = 1 - Math.pow(1 - p, 3);
      node.textContent = format(target * eased);
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  function tickClock() {
    const now = new Date();
    $("admClock").textContent = clock(now);
    $("admClock").setAttribute("datetime", now.toISOString());
    $("admToday").textContent = now.toLocaleDateString("en-GB", { ...nepal, weekday: "long", day: "numeric", month: "long", year: "numeric" });
  }

  /* --------------------------------------------- headline and city ledger */
  function renderSummary(s) {
    const r = s.rides || {}, a = s.applications || {};
    const toApprove = Number(a.pending || 0) + Number(a.under_review || 0);
    const waiting = Number(r.searching || 0);
    const head = $("admHeadline");
    head.classList.toggle("is-clear", !toApprove && !waiting);
    if (!toApprove && !waiting) {
      head.textContent = "All clear. Nobody is waiting on you.";
    } else {
      const parts = [];
      if (toApprove) parts.push('<a href="#adminApprovals"><b data-n="'+toApprove+'">'+toApprove+'</b> '+plural(toApprove, "driver wants", "drivers want")+' approval</a>');
      if (waiting) parts.push('<a href="#adminWaiting"><b data-n="'+waiting+'">'+waiting+'</b> '+plural(waiting, "rider needs", "riders need")+' a driver</a>');
      const quiet = !toApprove ? ' <span class="desk-quiet">No drivers to approve.</span>' : !waiting ? ' <span class="desk-quiet">No riders are waiting.</span>' : "";
      head.innerHTML = parts.join(" and ") + "." + quiet;
      head.querySelectorAll("b[data-n]").forEach(b => countIn(b, b.dataset.n));
    }
    countIn($("opsActiveRides"), Number(r.active || 0));
    countIn($("opsOnlineDrivers"), Number(s.onlineDrivers || 0));
    countIn($("opsCompletedRides"), Number(r.completed || 0));
    countIn($("opsFare"), Number(s.completedFare || 0), money);
    $("opsCommission").textContent = money(s.commission);
    state.counted = true;
  }
  function setCount(id, value) {
    const node = $(id);
    node.textContent = String(value);
    node.classList.toggle("has-items", value > 0);
  }

  /* ------------------------------------------- queue 1: drivers to approve */
  function plate(number) {
    const raw = String(number || "").trim();
    if (!raw) return '<div class="plate is-missing">No plate given</div>';
    // Nepali plates read as two lines: zone and class above, the number below ("Ko 1 Pa" / "2231").
    const split = raw.match(/^(.*\D)\s*(\d{1,4})$/);
    const lines = split && split[1].trim() ? [split[1].trim(), split[2]] : [raw];
    return '<div class="plate" role="img" aria-label="Number plate '+esc(raw)+'">'+lines.map(line => '<span>'+esc(line)+'</span>').join("")+'</div>';
  }
  async function loadApprovals() {
    const [pending, checking] = await Promise.all([
      overview({ section: "applications", status: "pending", limit: "100" }),
      overview({ section: "applications", status: "under_review", limit: "100" })
    ]);
    renderSummary(pending.summary || {});
    const rows = [...(pending.rows || []), ...(checking.rows || [])]
      .sort((x, y) => new Date(x.created_at || x.updated_at) - new Date(y.created_at || y.updated_at));
    setCount("approvalCount", rows.length);
    $("approvalList").innerHTML = rows.length ? rows.map(x => {
      const vehicle = [x.vehicle_model, x.vehicle_color && x.vehicle_color.toLowerCase()].filter(Boolean).join(", ");
      return '<article class="admin-item desk-app"><div>'+plate(x.vehicle_number)+'<span class="plate-kind">'+esc(x.vehicle)+'</span></div>'+
        '<div class="desk-app-who"><strong>'+esc(x.name)+'</strong>'+
        (vehicle ? '<p>'+esc(vehicle)+'</p>' : "")+
        '<p>'+(x.license ? 'Licence '+esc(x.license) : '<span class="desk-flag">No licence number given</span>')+'</p>'+
        '<p class="desk-meta">'+esc(x.phone)+', applied '+esc(ago(x.created_at))+(x.status === "under_review" ? ". Being checked" : "")+'</p></div>'+
        '<div class="admin-item-actions"><button type="button" class="primary-btn btn-approve" data-app-action="approved" data-app-id="'+esc(x.id)+'">Approve</button>'+
        '<button type="button" class="secondary-btn" data-app-action="action_required" data-app-id="'+esc(x.id)+'">Ask for changes</button>'+
        '<button type="button" class="secondary-btn btn-quiet" data-app-action="rejected" data-app-id="'+esc(x.id)+'">Reject</button></div></article>';
    }).join("") : empty("No drivers to approve", "New applications appear here as soon as drivers send them.");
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
      await retire(button.closest(".admin-item"));
      await refreshAll();
    } catch (error) { window.alert(error.message || "Could not save the decision."); button.disabled = false; }
  }

  /* ------------------------------------ queue 2: riders waiting for a driver */
  function waitText(since) {
    const seconds = Math.max(0, Math.floor((Date.now() - new Date(since).getTime()) / 1000));
    if (seconds >= 3600) return Math.floor(seconds / 3600) + " h " + Math.floor((seconds % 3600) / 60) + " m";
    return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  }
  function tickWaits() {
    document.querySelectorAll(".desk-ticket[data-since]").forEach(ticket => {
      const since = ticket.dataset.since, minutes = (Date.now() - new Date(since).getTime()) / 60000;
      ticket.querySelector(".desk-wait b").textContent = waitText(since);
      ticket.classList.toggle("is-late", minutes >= 5 && minutes < 10);
      ticket.classList.toggle("is-urgent", minutes >= 10);
    });
  }
  async function loadWaiting() {
    const data = await overview({ section: "rides", status: "searching", limit: "50" });
    const rows = (data.rows || []).slice().sort((x, y) => new Date(x.created_at) - new Date(y.created_at));
    setCount("waitingCount", Number(data.total || rows.length));
    $("waitingList").innerHTML = rows.length ? rows.map(x =>
      '<article class="admin-item desk-ticket" data-since="'+esc(x.created_at)+'">'+
      '<div class="desk-wait" aria-label="Waiting time"><b>'+esc(waitText(x.created_at))+'</b><small>waiting</small></div>'+
      '<ol class="desk-route" aria-label="Trip"><li>'+esc(x.pickup)+'</li><li>'+esc(x.destination)+'</li></ol>'+
      '<div class="admin-item-actions"><button type="button" class="secondary-btn" data-find-driver="'+esc(x.id)+'">Find a driver</button></div>'+
      '<p class="desk-meta">'+esc(x.vehicle)+', '+esc(money(x.fare))+', '+esc(String(x.payment || "").toLowerCase())+'. Rider '+tel(x.passenger_phone, "unknown")+'</p>'+
      '<div class="admin-item-drivers" hidden></div></article>'
    ).join("") : empty("No riders are waiting", "When a request goes unanswered it shows up here with a running timer.");
    tickWaits();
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
        ? '<ul>'+list.slice(0, 5).map(c => '<li><span><strong>'+esc(c.name || "Driver")+'</strong>, '+esc(c.distanceKm)+' km away. '+esc(c.phone)+'</span><button type="button" class="primary-btn" data-assign="'+esc(c.phone)+'">Assign</button></li>').join("")+'</ul><p class="fine-print">Closest and best-rated drivers first.</p>'
        : '<p class="fine-print">No free, approved driver is online within 12 km right now.</p>';
      box.querySelectorAll("[data-assign]").forEach(assign => assign.addEventListener("click", async () => {
        box.querySelectorAll("[data-assign]").forEach(b => { b.disabled = true; });
        assign.textContent = "Assigning…";
        try {
          await send("/api/admin/rides/" + encodeURIComponent(rideId) + "/assign", "POST", { driverPhone: assign.dataset.assign });
          box.innerHTML = '<p class="fine-print">Assigned to ' + esc(assign.dataset.assign) + '. The driver can now pick up the rider.</p>';
          setTimeout(async () => { await retire(button.closest(".admin-item")); refreshAll(); }, 1200);
        } catch (error) { box.innerHTML = '<div class="admin-ops-error">'+esc(error.message)+'</div>'; }
      }));
    } catch (error) { box.innerHTML = '<div class="admin-ops-error">'+esc(error.message)+'</div>'; }
  }

  /* ------------------------------------------------- revenue and ride charts */
  const charts = {
    revenue: {
      el: () => $("revenueChart"), table: () => $("revenueTable"),
      keys: [
        { key: "driverEarning", label: "Driver earnings", color: "var(--desk-s-earning)" },
        { key: "commission", label: "GoRide commission", color: "var(--desk-s-commission)" }
      ],
      totalLabel: "Gross fares", format: money, axis: v => compact.format(v), average: true,
      emptyText: "No completed trips in this period", noun: "revenue"
    },
    rides: {
      el: () => $("rideChart"), table: () => $("rideTable"),
      keys: [
        { key: "completed", label: "Completed", color: "var(--desk-s-completed)" },
        { key: "open", label: "Still open", color: "var(--desk-s-open)" },
        { key: "cancelled", label: "Cancelled or declined", color: "var(--desk-s-cancelled)" }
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
    const sum = key => data.reduce((total, d) => total + Number(d[key] || 0), 0);
    const fare = sum("fare"), commission = sum("commission"), trips = sum("trips");
    const requested = sum("requested"), completed = sum("completed"), cancelled = sum("cancelled");
    const span = "the last " + data.length + " days";
    const n = value => '<b>'+esc(Number(value).toLocaleString("en-IN"))+'</b>';
    $("admRevSentence").innerHTML = fare
      ? '<b>'+esc(money(fare))+'</b> in fares from '+n(trips)+' '+plural(trips, "trip", "trips")+' over '+span+'. GoRide kept <b>'+esc(money(commission))+'</b>.'
      : 'No trips were completed over '+span+'.';
    $("admRideSentence").innerHTML = requested
      ? n(requested)+' '+plural(requested, "ride", "rides")+' requested over '+span+'. '+n(completed)+' completed (<b>'+Math.round(completed / requested * 100)+'%</b>), '+n(cancelled)+' cancelled or declined.'
      : 'Nobody requested a ride over '+span+'.';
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
      body.innerHTML = rows.length ? rows.map(x => '<tr><td><strong>'+esc(x.name)+'</strong></td><td>'+esc(x.phone)+'<small>'+esc(x.email || "")+'</small></td><td>'+esc(roleLabel[x.role] || x.role)+'</td><td>'+esc(date(x.created_at))+'</td></tr>').join("") : '<tr><td colspan="4">Nobody matches.</td></tr>';
    } else if (state.section === "rides") {
      head.innerHTML = "<tr><th>Trip</th><th>People</th><th>Status</th><th>Fare</th><th>When</th></tr>";
      body.innerHTML = rows.length ? rows.map(x => '<tr><td><strong>'+esc(x.pickup)+'</strong><small>to '+esc(x.destination)+', '+esc(x.vehicle)+'</small></td><td>'+tel(x.passenger_phone, "Rider unknown")+'<small>Driver: '+tel(x.driver_phone, "none yet")+'</small></td><td>'+statusTag(x.status, rideLabel[x.status] || words(x.status))+''+(x.rating ? '<small>★ '+esc(x.rating)+'</small>' : "")+'</td><td>'+esc(money(x.fare))+'<small>'+esc(x.payment)+'</small></td><td>'+esc(date(x.created_at))+'</td></tr>').join("") : '<tr><td colspan="5">No rides match.</td></tr>';
    } else if (state.section === "applications") {
      head.innerHTML = "<tr><th>Driver</th><th>Vehicle</th><th>Status</th><th>Decision</th></tr>";
      body.innerHTML = rows.length ? rows.map(x => '<tr><td><strong>'+esc(x.name)+'</strong><small>'+esc(x.phone)+'</small></td><td>'+esc(x.vehicle)+'<small>'+esc(x.vehicle_number || "No number plate")+'</small><small>Licence: '+esc(x.license || "not given")+'</small></td><td>'+statusTag(x.status, appLabel[x.status] || words(x.status))+'<small>'+esc(x.admin_note || "")+'</small></td><td><div class="admin-item-actions">'+(x.status === "approved" ? "" : '<button class="secondary-btn" data-app-action="approved" data-app-id="'+esc(x.id)+'">Approve</button>')+(["rejected","suspended"].includes(x.status) ? "" : '<button class="secondary-btn" data-app-action="rejected" data-app-id="'+esc(x.id)+'">Reject</button>')+'</div></td></tr>').join("") : '<tr><td colspan="4">No driver applications match.</td></tr>';
      bindReview(body);
    } else {
      head.innerHTML = "<tr><th>What</th><th>Change</th><th>Note</th><th>When</th></tr>";
      body.innerHTML = rows.length ? rows.map(x => '<tr><td>'+esc(words(x.category))+'<small>'+esc(x.record_id)+'</small></td><td>'+esc(words(x.action))+'</td><td>'+esc(x.note || "—")+'<small>By: '+esc(x.actor || "System")+'</small></td><td>'+esc(date(x.created_at))+'</td></tr>').join("") : '<tr><td colspan="4">No history yet.</td></tr>';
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
      $("adminOpsUpdated").textContent = "Updated " + clock(Date.now());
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
  const navLinks = [...document.querySelectorAll(".desk-nav a")];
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
    refreshAll();
    // Wait clocks on rider tickets tick every second; the Nepal-time clock follows.
    tickClock();
    setInterval(() => { tickWaits(); if (new Date().getSeconds() === 0) tickClock(); }, 1000);
    // Keep the two queues fresh while the page is open, without hammering the database.
    timer = setInterval(() => { if (document.visibilityState === "visible") refreshAll(); }, 30000);
  }
  /* Live queues. app.js already re-reads /api/state every 1.5 s. When a ride or a driver
     application appears or changes status (a phone booking, an accept, a cancel), reload the
     queues straight away instead of waiting for the 30 s refresh or a page reload. */
  let lastSignature = null, liveTimer;
  function liveSignature() {
    const current = window.GoRide?.state?.() || {};
    const rides = (current.rides || []).map(r => r.id + ":" + r.status);
    const apps = (current.applications || []).map(a => a.id + ":" + a.status);
    return rides.join(",") + "|" + apps.join(",");
  }
  function onStateUpdated() {
    if (!started) return;
    const signature = liveSignature();
    if (lastSignature === null) { lastSignature = signature; return; }
    if (signature === lastSignature) return;
    lastSignature = signature;
    clearTimeout(liveTimer);
    liveTimer = setTimeout(refreshQueues, 200); // one reload for a burst of changes
  }
  async function refreshQueues() {
    if (state.busy) { liveTimer = setTimeout(refreshQueues, 500); return; }
    state.busy = true;
    try {
      await Promise.all([loadApprovals(), loadWaiting(), loadRecords()]);
      setError("");
      $("adminOpsUpdated").textContent = "Updated " + clock(Date.now());
    } catch { /* the next 30 s refresh shows any error */ }
    finally { state.busy = false; }
  }
  window.addEventListener("goride:state-updated", onStateUpdated);

  window.addEventListener("goride:authenticated", e => { if (e.detail?.role === "admin") start(); });
  if (window.GoRide?.getSession?.()?.role === "admin") start();
  window.addEventListener("pagehide", () => clearInterval(timer));
})();
