const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const server = read("server.js");
const admin = read("public/admin-console.js");
const page = read("public/admin.html");

test("operations overview is admin-only and paginated", () => {
  const start = server.indexOf('route("GET", "/api/admin/overview"');
  const end = server.indexOf('route("GET", "/api/state"', start);
  assert.ok(start >= 0 && end > start, "admin overview route exists before general state route");
  const route = server.slice(start, end);
  assert.match(route, /user\.role !== "admin"/);
  assert.match(route, /limit = Math\.max\(10, Math\.min\(100/);
  assert.match(route, /limit \$3 offset \$4/);
  assert.match(route, /section/);
  assert.match(route, /ride_events/);
  assert.match(route, /application_events/);
  assert.match(route, /account_link_audit/);
});

test("admin overview exposes operational fields, never authentication secrets", () => {
  const start = server.indexOf('route("GET", "/api/admin/overview"');
  const end = server.indexOf('route("GET", "/api/state"', start);
  const route = server.slice(start, end);
  assert.match(route, /select id, name, phone, email, role, created_at/);
  assert.doesNotMatch(route, /password_hash|otp_hash|token_hash|neon_auth_user_id|goride_admin_session/);
  assert.match(route, /onlineDrivers/);
  assert.match(route, /completedFare/);
});

test("admin console escapes displayed values and calls the protected API", () => {
  assert.match(admin, /\/api\/admin\/overview\?/);
  assert.match(admin, /replace\(\/\[&<>/);
  assert.match(admin, /credentials:"same-origin"/);
  assert.match(page, /admin-console\.js/);
  assert.match(page, /adminOpsRows/);
});


test("staff sign in with Neon Auth email and password, with no authenticator code", () => {
  assert.ok(page.includes('id="adminEmail"'));
  assert.ok(page.includes('id="adminPassword"'));
  assert.ok(!page.includes('id="adminCode"'), "the code field is gone");
  const signIn = page.indexOf('fetch("/api/auth/neon/sign-in/email"');
  const verify = page.indexOf('fetch("/api/admin/login"');
  assert.ok(signIn >= 0 && verify > signIn);
  assert.doesNotMatch(page.slice(verify), /adminCode|adminPassword/);
});

test("the simple admin page puts the two queues first and tucks extra tools away", () => {
  const view = page.slice(page.indexOf('id="adminView"'));
  const order = ["admin-today", 'id="adminApprovals"', 'id="adminWaiting"', 'id="adminRecords"', 'id="adminMoreTools"'];
  const positions = order.map(marker => view.indexOf(marker));
  positions.forEach((at, index) => assert.ok(at >= 0, order[index] + " is on the page"));
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, "sections appear in this order");
  assert.match(page, /<details class="panel admin-more" id="adminMoreTools">/);
  assert.match(page, /href="\/call\.html"/);
});

test("the queues read only through the protected admin API", () => {
  assert.match(admin, /section: "applications", status: "pending"/);
  assert.match(admin, /section: "applications", status: "under_review"/);
  assert.match(admin, /section: "rides", status: "searching"/);
  assert.match(admin, /"\/api\/admin\/rides\/" \+ encodeURIComponent\(rideId\) \+ "\/candidates"/);
  assert.match(admin, /"\/api\/admin\/rides\/" \+ encodeURIComponent\(rideId\) \+ "\/assign", "POST"/);
  assert.match(admin, /"\/api\/applications\/" \+ encodeURIComponent\(id\), "PATCH"/);
  // Rejecting or asking for changes still needs a reason the driver will see.
  assert.match(admin, /\["action_required","rejected"\]\.includes\(status\)/);
});

test("extra admin tools mount inside More tools and load only when opened", () => {
  const assistive = read("public/assistive-features.js");
  assert.match(assistive, /const more = \$\("adminMoreToolsBody"\);/);
  assert.match(assistive, /details\.addEventListener\("toggle"/);
});

test("trends feed the revenue and ride charts, admin-only and day-bucketed in Nepal time", () => {
  const start = server.indexOf('route("GET", "/api/admin/trends"');
  assert.ok(start >= 0, "trends route exists");
  const route = server.slice(start, server.indexOf("\n});", start));
  assert.match(route, /user\.role !== "admin"/);
  assert.match(route, /\[7, 14, 30, 90\]\.includes\(asked\)/);
  assert.match(route, /Asia\/Kathmandu/);
  assert.match(route, /generate_series/);
  assert.doesNotMatch(route, /password_hash|otp_hash|token_hash|passenger_phone|driver_phone/);
  assert.match(admin, /"\/api\/admin\/trends\?days="/);
  assert.match(admin, /loadTrends\(!state\.trends\)\.catch\(chartError\)/, "a chart failure never blocks the queues");
});

test("charts have a legend, a table view and keyboard reading", () => {
  for (const id of ["revenueChart", "rideChart", "revenueTable", "rideTable"]) assert.ok(page.includes('id="' + id + '"'), id);
  assert.equal((page.match(/class="adm-legend"/g) || []).length, 2);
  assert.equal((page.match(/View as table/g) || []).length, 2);
  assert.match(admin, /ArrowLeft/);
  assert.match(page, /href="\/admin\.css"/);
  assert.match(read("public/admin.css"), /prefers-reduced-motion: reduce/);
});

test("admin type is self-hosted Barlow and plates render from the vehicle number", () => {
  const css = read("public/ui.css");
  for (const file of ["barlow-latin-400-normal", "barlow-condensed-latin-700-normal"]) {
    assert.match(css, new RegExp("/fonts/barlow/" + file + "\\.woff2"));
    assert.ok(fs.existsSync(path.join(__dirname, "..", "public/fonts/barlow", file + ".woff2")), file + " is shipped");
  }
  assert.ok(fs.existsSync(path.join(__dirname, "..", "public/fonts/barlow/OFL.txt")), "font licence ships with the fonts");
  assert.match(server, /"\.woff2": "font\/woff2"/);
  assert.doesNotMatch(page, /fonts\.googleapis\.com/);
  assert.match(admin, /function plate\(number\)/);
  assert.match(admin, /aria-label="Number plate '\+esc\(raw\)/);
});

test("every page shares one theme: ui.css, self-hosted type, the same theme colour", () => {
  const pages = ["index", "auth", "admin", "call", "place-ai", "reset-password", "about", "privacy", "trip"];
  for (const name of pages) {
    const html = read("public/" + name + ".html");
    assert.match(html, /href="\/ui\.css"/, name + " loads the shared ui.css");
    assert.doesNotMatch(html, /fonts\.(googleapis|gstatic)\.com/, name + " does not call Google Fonts");
    assert.match(html, /name="theme-color" content="#E8ECE9"/i, name + " uses the desk ground as theme colour");
  }
  const ui = read("public/ui.css");
  assert.match(ui, /--gr-font-cond:/);
  assert.match(ui, /\/fonts\/mukta\/mukta-devanagari-400-normal\.woff2/);
  assert.ok(fs.existsSync(path.join(__dirname, "..", "public/fonts/mukta/OFL.txt")));
  for (const css of ["admin.css", "rider.css", "trip.css", "public-info.css", "feature-shell.css", "place-ai-demo.css", "call-desk.css"]) {
    assert.doesNotMatch(read("public/" + css), /Plus Jakarta/, css + " uses the shared type");
  }
});
