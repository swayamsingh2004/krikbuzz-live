// Tiny structured logger (JSON lines). Silent when LOG_LEVEL=silent (tests).
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

export function createLogger(base = {}) {
  const min = LEVELS[process.env.LOG_LEVEL || 'info'] ?? 20;
  const out = (level) => (obj, msg) => {
    if (LEVELS[level] < min) return;
    if (typeof obj === 'string') [obj, msg] = [{}, obj];
    const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...base, ...obj });
    (level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(line + '\n');
  };
  return { debug: out('debug'), info: out('info'), warn: out('warn'), error: out('error') };
}
