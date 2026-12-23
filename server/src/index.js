import { loadConfig } from './config.js';
import { createServer } from './app.js';
import { DEMO_ID } from './services/matches.js';

const config = loadConfig();
const srv = await createServer(config);
const { log } = srv;

if (config.runSimulator) srv.services.matches.startLoop(DEMO_ID);

srv.server.listen(config.port, () => {
  log.info(
    {
      port: config.port,
      bus: srv.bus.kind,
      llm: srv.services.llm.provider,
      ballIntervalMs: config.ballIntervalMs,
      overs: config.demoOvers,
    },
    'Krikbuzz Live is up',
  );
});

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  log.info({ signal }, 'shutting down');
  const t = setTimeout(() => process.exit(1), 8000);
  t.unref();
  await srv.close().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
