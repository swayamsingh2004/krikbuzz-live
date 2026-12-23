// All runtime configuration, read once from the environment.

const env = process.env;
const int = (v, d) => (v === undefined || v === '' ? d : Number.parseInt(v, 10));

function llmConfig() {
  const provider =
    env.LLM_PROVIDER ||
    (env.GROQ_API_KEY && 'groq') ||
    (env.GEMINI_API_KEY && 'gemini') ||
    (env.OPENROUTER_API_KEY && 'openrouter') ||
    'none';
  const presets = {
    // Groq's free tier is 100 requests/day *per model*, so each feature gets
    // its own model (and quota). gpt-oss-safeguard is built for moderation.
    groq: {
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'qwen/qwen3.8-27b',
      models: {
        commentary: 'qwen/qwen3.8-27b',
        ask: 'openai/gpt-oss-120b',
        moderation: 'openai/gpt-oss-safeguard-20b',
        summary: 'openai/gpt-oss-20b',
      },
      perDay: 95,
      key: env.GROQ_API_KEY,
    },
    gemini: {
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      model: 'gemini-2.5-flash',
      key: env.GEMINI_API_KEY,
    },
    openrouter: {
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'meta-llama/llama-3.1-8b-instruct',
      key: env.OPENROUTER_API_KEY,
    },
    none: { baseUrl: '', model: '', key: '' },
  };
  const p = presets[provider] || presets.none;
  const model = env.LLM_MODEL || p.model;
  const pick = (feature) => env[`LLM_MODEL_${feature.toUpperCase()}`] || (env.LLM_MODEL ? model : p.models?.[feature]) || model;
  const perDay = (feature, d) => int(env[`LLM_DAILY_${feature.toUpperCase()}`], d);
  // Budgets: a rolling 24 h cap per feature (sized to the provider's free
  // quota when features share a model, set them lower) and a per-minute cap.
  const day = p.perDay || 1000;
  return {
    provider: provider in presets ? provider : 'custom',
    baseUrl: env.LLM_BASE_URL || p.baseUrl,
    model,
    models: { commentary: pick('commentary'), ask: pick('ask'), moderation: pick('moderation'), summary: pick('summary') },
    apiKey: env.LLM_API_KEY || p.key || '',
    timeoutMs: int(env.LLM_TIMEOUT_MS, 6000),
    budgets: {
      commentary: { perDay: perDay('commentary', day), perMinute: int(env.LLM_COMMENTARY_PER_MINUTE, 6) },
      ask: { perDay: perDay('ask', day), perMinute: 20 },
      moderation: { perDay: perDay('moderation', day), perMinute: 20 },
      summary: { perDay: perDay('summary', day), perMinute: 4 },
    },
    // "key": AI lines for wickets, boundaries and over/innings ends, while
    // someone is watching (fits free tiers). "all": every ball.
    commentaryMode: env.LLM_COMMENTARY_MODE || (provider === 'groq' ? 'key' : 'all'),
  };
}

export function loadConfig(overrides = {}) {
  const cfg = {
    port: int(env.PORT, 8080),
    nodeEnv: env.NODE_ENV || 'development',
    dbPath: env.DB_PATH || './data/krikbuzz.db',
    jwtSecret: env.JWT_SECRET || '',
    jwtTtl: env.JWT_TTL || '7d',
    adminEmail: env.ADMIN_EMAIL || (env.NODE_ENV === 'production' ? '' : 'admin@krikbuzz.local'),
    adminPassword: env.ADMIN_PASSWORD || (env.NODE_ENV === 'production' ? '' : 'admin12345'),
    redisUrl: env.REDIS_URL || '',
    instanceId: env.INSTANCE_ID || `node-${process.pid}`,
    ballIntervalMs: int(env.BALL_INTERVAL_MS, 2000),
    demoOvers: int(env.DEMO_OVERS, 20),
    runSimulator: env.RUN_SIMULATOR !== 'false',
    chatLimit: { max: int(env.CHAT_RATE_MAX, 5), windowMs: int(env.CHAT_RATE_WINDOW_MS, 10_000) },
    vapidSubject: env.VAPID_SUBJECT || 'mailto:admin@krikbuzz.local',
    vapidPublicKey: env.VAPID_PUBLIC_KEY || '',
    vapidPrivateKey: env.VAPID_PRIVATE_KEY || '',
    webDist: env.WEB_DIST || new URL('../../web/dist', import.meta.url).pathname,
    llm: llmConfig(),
    ...overrides,
  };
  if (overrides.llm) cfg.llm = { ...llmConfig(), ...overrides.llm };
  return cfg;
}
