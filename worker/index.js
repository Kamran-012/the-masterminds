const WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 5;
const requestBuckets = new Map();

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

function rateLimited(ip) {
  const now = Date.now();
  const bucket = requestBuckets.get(ip);
  if (!bucket || now - bucket.startedAt >= WINDOW_MS) {
    requestBuckets.set(ip, { startedAt: now, count: 1 });
    return false;
  }
  bucket.count += 1;
  return bucket.count > MAX_REQUESTS_PER_WINDOW;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      if (url.pathname !== "/api/driver-insights") return json({ error: "Not found" }, 404);
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
      const origin = request.headers.get("Origin");
      if (origin && origin !== url.origin) return json({ error: "Cross-origin request blocked" }, 403);
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      if (rateLimited(ip)) return json({ error: "Rate limit reached. Try again in a minute." }, 429);
      if (!env.GEMINI_API_KEY) return json({ error: "Gemini API secret is not configured on the Worker." }, 503);
      if (!env.GORIDE_INSIGHTS_ACCESS_TOKEN) return json({ error: "Insights access token is not configured on the Worker." }, 503);
      const auth = request.headers.get("Authorization") || "";
      if (auth !== `Bearer ${env.GORIDE_INSIGHTS_ACCESS_TOKEN}`) return json({ error: "Valid driver-insights access token required." }, 401);

      let rawBody;
      try { rawBody = await request.text(); } catch { return json({ error: "Could not read request body." }, 400); }
      if (rawBody.length > 10_000) return json({ error: "Request too large." }, 413);
      let body;
      try { body = JSON.parse(rawBody); } catch { return json({ error: "Invalid JSON body." }, 400); }
      if (!Array.isArray(body.zones) || body.zones.length < 1 || body.zones.length > 20) {
        return json({ error: "Provide between 1 and 20 aggregate zones." }, 400);
      }
      const zones = [];
      for (const item of body.zones) {
        if (!item || typeof item.zone !== "string" || !item.zone.trim() || item.zone.length > 60 ||
            !Number.isInteger(item.demand) || item.demand < 0 || item.demand > 500 ||
            !Number.isInteger(item.availableDrivers) || item.availableDrivers < 0 || item.availableDrivers > 500) {
          return json({ error: "Each zone needs a short label and integer demand/driver counts from 0 to 500." }, 400);
        }
        zones.push({ zone: item.zone.trim(), demand: item.demand, availableDrivers: item.availableDrivers });
      }

      const model = env.GEMINI_MODEL || "gemini-3.8-flash";
      const prompt = [
        "You are GoRide's driver-demand analyst.",
        "Use only the aggregate counts below. Do not infer exact earnings or guarantee income.",
        "For each area, compare pending ride requests with verified online drivers.",
        "Recommend which area appears to have higher demand relative to supply and explain uncertainty.",
        "Give practical, cautious guidance. Do not request or infer personal data.",
        "Return concise plain text with a short ranked summary.",
        "Aggregate zone data: " + JSON.stringify(zones)
      ].join("\n");
      let upstream;
      try {
        upstream = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
          body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { temperature: 0.2, maxOutputTokens: 500 } })
        });
      } catch {
        return json({ error: "Could not connect to Gemini. Try again later." }, 502);
      }
      const result = await upstream.json().catch(() => ({}));
      if (!upstream.ok) return json({ error: result.error?.message || "Gemini request failed." }, upstream.status === 429 ? 429 : 502);
      const insights = result.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("\n").trim();
      if (!insights) return json({ error: "Gemini returned no analysis." }, 502);
      return json({ insights });
    }
    return env.ASSETS.fetch(request);
  }
};
