/* Optional small-model client (Qwen3.5-0.8B served OpenAI-compatible locally).
 *
 * Off by default. Enabled only when GORIDE_LOCAL_LLM_URL points at a loopback
 * address, so a deployment can never silently ship rider text to a remote model.
 * Every failure returns null: the deterministic answer is always the fallback.
 */

const DEFAULT_TIMEOUT_MS = 2500;

function localModelConfig(env = process.env) {
  const url = String(env.GORIDE_LOCAL_LLM_URL || "").trim();
  const model = String(env.GORIDE_LOCAL_LLM_MODEL || "qwen3.5-0.8b").trim();
  if (!url) return { enabled: false, reason: "GORIDE_LOCAL_LLM_URL is not set" };
  let host;
  try {
    host = new URL(url).hostname;
  } catch {
    return { enabled: false, reason: "GORIDE_LOCAL_LLM_URL is not a valid URL" };
  }
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
    return { enabled: false, reason: "only a loopback model endpoint is allowed" };
  }
  return { enabled: true, url, model };
}

/** Ask the local model to rephrase an answer. Returns null when unavailable. */
async function complete({ prompt, system, maxTokens = 160 }, { env = process.env, fetchImpl = fetch } = {}) {
  const config = localModelConfig(env);
  if (!config.enabled) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number(env.GORIDE_LOCAL_LLM_TIMEOUT_MS || DEFAULT_TIMEOUT_MS));
  try {
    const response = await fetchImpl(config.url.replace(/\/$/, "") + "/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        model: config.model,
        temperature: 0.2,
        max_tokens: maxTokens,
        messages: [
          ...(system ? [{ role: "system", content: system }] : []),
          { role: "user", content: String(prompt || "").slice(0, 2000) }
        ]
      })
    });
    if (!response.ok) return null;
    const payload = await response.json().catch(() => null);
    const text = payload?.choices?.[0]?.message?.content;
    return typeof text === "string" && text.trim() ? text.trim().slice(0, 1200) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { DEFAULT_TIMEOUT_MS, localModelConfig, complete };
