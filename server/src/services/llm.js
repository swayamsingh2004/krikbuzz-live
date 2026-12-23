// One client for any OpenAI-compatible chat endpoint (Groq, Gemini's
// OpenAI endpoint, OpenRouter). Every call has a hard timeout, and a circuit
// breaker stops hammering a provider that is failing or rate-limiting us.
// Callers always have a deterministic fallback, so "LLM down" never means
// "feature down".

export function createLlm({ config, log, fetchImpl = globalThis.fetch }) {
  const cfg = config.llm;
  const enabled = Boolean(cfg.apiKey && cfg.baseUrl && cfg.model);
  const breaker = { failures: 0, openUntil: 0 };
  const budgets = new Map(); // name -> timestamps in the last minute
  const stats = { calls: 0, ok: 0, failed: 0, skipped: 0 };

  function withinBudget(name, perMinute) {
    if (!perMinute) return true;
    const now = Date.now();
    const arr = (budgets.get(name) || []).filter((t) => t > now - 60_000);
    budgets.set(name, arr);
    if (arr.length >= perMinute) return false;
    arr.push(now);
    return true;
  }

  /**
   * Returns the model's text, or null when disabled, over budget, timed out
   * or failed. Never throws.
   */
  async function complete({ system, user, maxTokens = 200, temperature = 0.4, json = false, budget, timeoutMs }) {
    if (!enabled) return null;
    if (Date.now() < breaker.openUntil) {
      stats.skipped += 1;
      return null;
    }
    if (budget && !withinBudget(budget.name, budget.perMinute)) {
      stats.skipped += 1;
      return null;
    }
    stats.calls += 1;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs ?? cfg.timeoutMs);
    try {
      const body = {
        model: cfg.model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        max_tokens: maxTokens,
        temperature,
      };
      if (json) body.response_format = { type: 'json_object' };
      const res = await fetchImpl(`${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const retryAfter = Number(res.headers.get('retry-after')) || 0;
        throw Object.assign(new Error(`LLM HTTP ${res.status}`), { status: res.status, retryAfter });
      }
      const data = await res.json();
      const text = data?.choices?.[0]?.message?.content;
      if (typeof text !== 'string' || !text.trim()) throw new Error('empty LLM response');
      breaker.failures = 0;
      stats.ok += 1;
      return text.trim();
    } catch (err) {
      stats.failed += 1;
      breaker.failures += 1;
      const rateLimited = err.status === 429;
      if (rateLimited || breaker.failures >= 3) {
        const pause = rateLimited ? Math.max(err.retryAfter * 1000, 15_000) : 30_000;
        breaker.openUntil = Date.now() + pause;
        breaker.failures = 0;
      }
      log.warn({ err: String(err.message || err) }, 'llm call failed; using fallback');
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    enabled,
    provider: enabled ? cfg.provider : 'none',
    model: enabled ? cfg.model : null,
    complete,
    stats: () => ({ ...stats, breakerOpen: Date.now() < breaker.openUntil }),
  };
}

/** Pull the first JSON object out of a model reply (tolerates ```json fences). */
export function parseJsonReply(text) {
  if (!text) return null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}
