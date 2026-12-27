#!/usr/bin/env node
// Starts Open-OverLeaf. Flags map to the OPEN_OVERLEAF_* environment variables; see the README.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return undefined;
  const a = args[i];
  return a.includes('=') ? a.split('=').slice(1).join('=') : args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : 'true';
};

if (args.includes('--help') || args.includes('-h')) {
  console.log(`Usage: open-overleaf [options]

  --port <n>        Port to listen on (default 3210)
  --host <addr>     Address to bind (default 127.0.0.1; use 0.0.0.0 to share on a network)
  --data <dir>      Where projects are stored (default ~/.open-overleaf)
  --single-user     No sign-in, one local account. Only for a server on 127.0.0.1
  --open            Open the browser after starting
`);
  process.exit(0);
}

if (flag('port')) process.env.OPEN_OVERLEAF_PORT = flag('port');
if (flag('host')) process.env.OPEN_OVERLEAF_HOST = flag('host');
if (flag('data')) process.env.OPEN_OVERLEAF_DATA_DIR = flag('data');
if (args.includes('--single-user')) process.env.OPEN_OVERLEAF_SINGLE_USER = '1';

// node:sqlite still calls itself experimental on Node 22; that warning only confuses people.
const emitWarning = process.emitWarning.bind(process);
process.emitWarning = (warning, ...rest) => {
  if (/SQLite is an experimental feature/.test(String(warning?.message ?? warning))) return;
  return emitWarning(warning, ...rest);
};

const here = path.dirname(fileURLToPath(import.meta.url));
const entry = path.join(here, '..', 'dist', 'server', 'index.js');
if (!existsSync(entry)) {
  console.error('Open-OverLeaf is not built yet. Run: npm run build');
  process.exit(1);
}
const { start } = await import(entry);
const { port, config, stop } = await start();
const host = config.host === '0.0.0.0' ? 'localhost' : config.host;
const url = `http://${host}:${port}`;
console.log(`Open-OverLeaf is running at ${url}`);
console.log(`Projects are stored in ${config.dataDir}`);
let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (stopping) process.exit(1);
    stopping = true;
    console.log('Saving and shutting down...');
    stop().finally(() => process.exit(0));
  });
}
if (args.includes('--open')) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
  spawn(cmd, [url], { stdio: 'ignore', detached: true, shell: process.platform === 'win32' }).unref();
}
