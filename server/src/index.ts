import http from 'node:http';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { Auth } from './auth.js';
import { Recto } from './service.js';
import { createApp, VERSION } from './app.js';
import { attachWebSockets } from './ws.js';
import { detectTex } from './compile.js';

// node:sqlite prints an "experimental" warning on Node 22; it is stable enough for our use.
const emit = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const text = typeof warning === 'string' ? warning : warning.message;
  if (/SQLite is an experimental feature/.test(text)) return;
  return (emit as (...a: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;

export async function start(overrides: Partial<ReturnType<typeof loadConfig>> = {}) {
  const config = { ...loadConfig(), ...overrides };
  const db = openDb(config.dataDir);
  const auth = new Auth(db, config);
  const recto = new Recto(config, db);
  const app = createApp(config, db, recto, auth);
  const server = http.createServer(app);
  const wss = attachWebSockets(server, recto, auth);
  await new Promise<void>((resolve) => server.listen(config.port, config.host, resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : config.port;
  const stop = async () => {
    await recto.shutdown();
    for (const c of wss.clients) c.terminate();
    wss.close();
    const closed = new Promise<void>((r) => server.close(() => r()));
    server.closeAllConnections();
    await closed;
    db.close();
  };
  return { server, port, config, recto, db, stop };
}

const isMain = process.argv[1] && /(?:^|[\\/])(index\.(?:ts|js))$/.test(process.argv[1]);
if (isMain) {
  start()
    .then(async ({ port, config, stop }) => {
      const tex = await detectTex();
      const host = config.host === '0.0.0.0' ? 'localhost' : config.host;
      console.log(`Recto ${VERSION} is running at http://${host}:${port}`);
      console.log(`Data folder: ${config.dataDir}`);
      if (!tex.latexmk) console.warn('Warning: latexmk was not found, so documents will not compile. Install TeX Live or use the Docker image.');
      else console.log(tex.version ?? 'TeX found');
      if (config.singleUser) console.log('Single-user mode: no sign-in. Keep the server on 127.0.0.1.');
      let stopping = false;
      for (const sig of ['SIGINT', 'SIGTERM'] as const) {
        process.on(sig, () => {
          if (stopping) process.exit(1);
          stopping = true;
          console.log('Saving and shutting down...');
          stop().finally(() => process.exit(0));
        });
      }
    })
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
