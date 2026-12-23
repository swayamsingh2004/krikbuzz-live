// One client for any OpenAI-compatible chat endpoint (Groq, Gemini's
// OpenAI endpoint, OpenRouter).
//
// Free tiers are small (Groq: 100 requests/day per model), so:
// - each feature (commentary, ask, moderation, summary) can use its own
//   model, and therefore its own quota;
// - each feature has a per-minute and a rolling 24 h budget, so one feature
//   can never starve another;
// - every model has its own circuit breaker (429 or repeated failures);
// - every call has a hard timeout.
// Callers always have a deterministic fallback, so "LLM unavailable" never
// means "feature down".

const DAY = 24 * 60 * 60 * 1000;

// Reasoning models spend hidden tokens before the answer; give them room
// and ask for low effort so short answers stay fast.
const isReasoning = (model) => /gpt-oss|qwq|deepseek-r1|o\d-|o\d$/.test(model);

export function createLlm({ config, log, fetchImpl = globalThis.fetch }) {
  const cfg = config.llm;
  const enabled = Boolean(cfg.apiKey && cfg.baseUrl && cfg.model);
  const breakers = new Map(); // model -> { failures, openUntil }
  const usage = new Map(); // feature -> timestamps (last 24 h)
  const stats = { calls: 0, ok: 0, failed: 0, skipped: 0, byFeature: {} };

  const modelFor = (feature) => cfg.models?.[feature] || cfg.model;
  const breaker = (model) => {
    if (!breakers.has(model)) breakers.set(model, { failures: 0, openUntil: 0 });
    return breakers.get(model);
  };

  function withinBudget(feature) {
    const b = cfg.budgets?.[feature];
    if (!b) return true;
    const now = Date.now();
    const arr = (usage.get(feature) || []).filter((t) => t > now - DAY);
    usage.set(feature, arr);
    const lastMinute = arr.filter((t) => t > now - 60_000).length;
    if ((b.perDay && arr.length >= b.perDay) || (b.perMinute && lastMinute >= b.perMinute)) return false;
    return true;
  }

  /** Can this feature make a call right now? (cheap, no side effects) */
  function available(feature) {
    if (!enabled) return false;
    return Date.now() >= breaker(modelFor(feature)).openUntil && withinBudget(feature);
  }

  /**
   * Returns the model's text, or null when disabled, over budget, timed out
   * or failed. Never throws.
   */
  async function complete({ feature = 'default', system, user, maxTokens = 200, temperature = 0.4, json = false, timeoutMs }) {
    if (!enabled) return null;
    const model = modelFor(feature);
    const br = breaker(model);
    const fs = (stats.byFeature[feature] ||= { ok: 0, failed: 0, skipped: 0, model });
    if (Date.now() < br.openUntil || !withinBudget(feature)) {
      stats.skipped += 1;
      fs.skipped += 1;
      return null;
    }
    if (!usage.has(feature)) usage.set(feature, []);
    usage.get(feature).push(Date.now());
    stats.calls += 1;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs ?? cfg.timeoutMs);
    try {
      const body = {
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        max_tokens: isReasoning(model) ? maxTokens + 400 : maxTokens,
        temperature,
      };
      if (isReasoning(model)) body.reasoning_effort = 'low';
      if (json) body.response_format = { type: 'json_object' };
      const res = await fetchImpl(`${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const retryAfter = Number(res.headers.get('retry-after')) || 0;
        let detail = '';
        try {
          detail = (await res.json())?.error?.message || '';
        } catch {
          /* no body */
        }
        throw Object.assign(new Error(`LLM HTTP ${res.status} ${detail}`.trim()), { status: res.status, retryAfter });
      }
      const data = await res.json();
      const text = data?.choices?.[0]?.message?.content;
      if (typeof text !== 'string' || !text.trim()) throw new Error('empty LLM response');
      br.failures = 0;
      stats.ok += 1;
      fs.ok += 1;
      return text.trim();
    } catch (err) {
      stats.failed += 1;
      fs.failed += 1;
      br.failures += 1;
      const rateLimited = err.status === 429;
      const fatal = err.status === 401 || err.status === 403 || err.status === 404;
      if (rateLimited || fatal || br.failures >= 3) {
        const pause = fatal ? 10 * 60_000 : rateLimited ? Math.max(err.retryAfter * 1000, 30_000) : 30_000;
        br.openUntil = Date.now() + pause;
        br.failures = 0;
      }
      log.warn({ err: String(err.message || err), feature, model }, 'llm call failed; using fallback');
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    enabled,
    provider: enabled ? cfg.provider : 'none',
    model: enabled ? cfg.model : null,
    models: enabled ? Object.fromEntries(['commentary', 'ask', 'moderation', 'summary'].map((f) => [f, modelFor(f)])) : null,
    available,
    complete,
    stats: () => ({
      ...stats,
      breakersOpen: [...breakers].filter(([, b]) => Date.now() < b.openUntil).map(([m]) => m),
      usedToday: Object.fromEntries([...usage].map(([f, arr]) => [f, arr.filter((t) => t > Date.now() - DAY).length])),
    }),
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
