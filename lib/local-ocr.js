/* Optional local OCR client for the document checker.
 *
 * Off by default. Enabled only when GORIDE_OCR_URL points at a loopback
 * address, so a deployment can never silently ship document images to a remote
 * service. Every failure returns null: validation still runs without OCR.
 */

const DEFAULT_TIMEOUT_MS = 5000;

function ocrConfig(env = process.env) {
  const url = String(env.GORIDE_OCR_URL || "").trim();
  if (!url) return { enabled: false, reason: "GORIDE_OCR_URL is not set" };
  let host;
  try {
    host = new URL(url).hostname;
  } catch {
    return { enabled: false, reason: "GORIDE_OCR_URL is not a valid URL" };
  }
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
    return { enabled: false, reason: "only a loopback OCR endpoint is allowed" };
  }
  return { enabled: true, url };
}

async function extract(image, { env = process.env, fetchImpl = fetch } = {}) {
  const config = ocrConfig(env);
  if (!config.enabled) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number(env.GORIDE_OCR_TIMEOUT_MS || DEFAULT_TIMEOUT_MS));
  try {
    const response = await fetchImpl(config.url.replace(/\/$/, "") + "/ocr", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({ image: String(image || "").slice(0, 2_000_000) })
    });
    if (!response.ok) return null;
    const payload = await response.json().catch(() => null);
    const text = payload?.text;
    const confidence = Number(payload?.confidence);
    if (typeof text !== "string" || !text.trim()) return null;
    return { text: text.trim().slice(0, 10000), confidence: Number.isFinite(confidence) ? confidence : 0.5 };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { DEFAULT_TIMEOUT_MS, ocrConfig, extract };