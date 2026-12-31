import http from 'node:http';
import { loadConfig } from './config.js';
import { holdFolder, openDb } from './db.js';
import { Auth } from './auth.js';
import { Workspace } from './service.js';
import { createApp, VERSION } from './app.js';
import { attachWebSockets } from './ws.js';
import { RelayServer } from './relay.js';
import { detectTex } from './compile.js';
import { strayErrors } from './guard.js';

export async function start(overrides: Partial<ReturnType<typeof loadConfig>> = {}) {
  const config = { ...loadConfig(), ...overrides };
  const letGo = holdFolder(config.dataDir, config.key !== null);
  const db = openDb(config.dataDir);
  const auth = new Auth(db, config);
  const core = new Workspace(config, db);
  const app = createApp(config, db, core, auth);
  const relay = config.relay ? new RelayServer(config) : null;
  const server = http.createServer(app);
  // A large project can take longer than five minutes on a slow line, which is where Node would give up.
  server.requestTimeout = 60 * 60_000;
  const wss = attachWebSockets(server, core, auth, config, relay);
  await new Promise<void>((resolve, reject) => {
    if (config.key !== null) server.once('error', reject);
    server.listen(config.port, config.host, resolve);
  }).catch(async (e) => {
    // The app then tries another port, so nothing of this try may stay behind.
    wss.close();
    relay?.close();
    await core.shutdown();
    db.close();
    letGo();
    throw e;
  });
  // Only now is it certain that no other server is at work here.
  core.begin();
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : config.port;
  const stop = async () => {
    await core.shutdown();
    for (const c of wss.clients) c.terminate();
    wss.close();
    relay?.close();
    const closed = new Promise<void>((r) => server.close(() => r()));
    server.closeAllConnections();
    await closed;
    db.close();
    letGo();
  };
  return { server, port, config, core, db, relay, stop };
}

const isMain = process.argv[1] && /(?:^|[\\/])(index\.(?:ts|js))$/.test(process.argv[1]);
if (isMain) {
  start()
    .then(async ({ port, config, core, stop }) => {
      const tex = await detectTex();
      const host = config.host === '0.0.0.0' ? 'localhost' : config.host;
      console.log(`Open-OverLeaf ${VERSION} is running at http://${host}:${port}`);
      console.log(`Data folder: ${config.dataDir}`);
      if (!tex.latexmk) console.warn('Warning: latexmk was not found, so documents will not compile. Install TeX Live or use the Docker image.');
      else console.log(tex.version ?? 'TeX found');
      for (const m of tex.latexmk ? tex.missing : []) console.warn(`Not installed: ${m.name}, for ${m.for}`);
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
      const giveUp = () => {
        if (stopping) return;
        stopping = true;
        console.error('Too many unexpected errors. Saving and shutting down...');
        stop().finally(() => process.exit(1));
      };
      // A promise that fails with nobody waiting for it arrives here as well.
      process.on(
        'uncaughtException',
        strayErrors(() => core.docs.saveAll(), giveUp),
      );
    })
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
