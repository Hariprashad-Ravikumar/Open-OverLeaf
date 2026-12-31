/** The server edition, in a process of its own inside the app. The key comes in a message, since other programs can read the arguments and variables of a process. */
import { start } from '../../server/src/index.js';
import { strayErrors } from '../../server/src/guard.js';
import { Line, type Port } from './line.js';

export interface Begin {
  dataDir: string;
  key: string;
  /** The port of the last time, to try first. */
  port: number;
}
/** `line` comes with one end of a channel: a connection from the app itself. */
export type ToServer = { line: true } | { begin: Begin } | { newer: string | null } | { stop: true };
export type FromServer = { port: number } | { failed: string };

const app = process.parentPort;
let newer: string | null = null;
let stop = async () => {};
let take = (line: Port) => line.close();
let stopping = false;

const say = (what: FromServer) => app.postMessage(what);
const end = async (code: number) => {
  if (stopping) return;
  stopping = true;
  await stop().catch((e) => console.error(e));
  process.exit(code);
};

async function begin({ dataDir, key, port }: Begin) {
  const alone = { host: '127.0.0.1', singleUser: true, hosts: [], relay: false, trustProxy: [] };
  const config = { ...alone, localGit: true, privateUrls: true, dataDir, key, newer: () => newer };
  const srv = await start({ ...config, port }).catch((e: NodeJS.ErrnoException) => {
    // Another program has it now. EACCES is what Windows says for a range of ports that it keeps.
    if (port && (e.code === 'EADDRINUSE' || e.code === 'EACCES')) return start({ ...config, port: 0 });
    throw e;
  });
  stop = srv.stop;
  take = (port) => void srv.server.emit('connection', new Line(port));
  process.on(
    'uncaughtException',
    strayErrors(
      () => srv.core.docs.saveAll(),
      () => void end(1),
    ),
  );
  say({ port: srv.port });
}

app.on('message', ({ data, ports }: { data: ToServer; ports: Port[] }) => {
  if ('line' in data) take(ports[0]);
  else if ('begin' in data)
    begin(data.begin).catch((e: Error) => {
      console.error(e);
      say({ failed: e.message });
    });
  else if ('newer' in data) newer = data.newer;
  else void end(0);
});
