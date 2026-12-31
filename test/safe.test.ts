/** What must never happen: the server ends, or text is lost, because of one connection, one file or one bad moment. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import { strayErrors } from '../server/src/guard.js';
import { startProcess, signedIn, sleep, waitFor, type Client } from './helpers.js';
import { disk, join, leaveAll, listen } from './live.js';

let srv: Awaited<ReturnType<typeof startProcess>>;
let ada: Client;
let id: string;
const P = (rest: string, of = id) => `/api/projects/${of}${rest}`;

before(async () => {
  srv = await startProcess();
  ada = await signedIn(srv.base, 'ada');
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' }));
});
after(async () => {
  leaveAll();
  await srv.stop();
});

/** Says hello as a browser would and then sends bytes that no browser sends. */
async function raw(path: string, bytes: number[], cookie = ada.cookie) {
  const s = net.connect(srv.port, '127.0.0.1');
  s.on('error', () => {});
  const key = crypto.randomBytes(16).toString('base64');
  s.write(
    `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${key}\r\nCookie: ${cookie}\r\n\r\n`,
  );
  await new Promise<void>((r) => {
    s.once('data', () => r());
    s.once('close', () => r());
  });
  s.write(Buffer.from(bytes));
  await sleep(150);
  s.destroy();
}
async function alive() {
  assert.equal(srv.out.ended, false, srv.out.log);
  assert.equal((await fetch(`${srv.base}/api/status`)).status, 200);
}

test('a broken message on a socket closes that socket and nothing else', async () => {
  const { docId } = await ada.call('GET', P('/doc?path=main.tex'));
  const badCode = [0x8f, 0x80, 0, 0, 0, 0];
  const badText = [0x81, 0x82, 0, 0, 0, 0, 0xff, 0xff];
  for (const path of [`/ws/events/${id}`, `/ws/doc/${id}/${docId}`, '/ws/events/nothing', `/ws/other/${id}`])
    for (const bytes of [badCode, badText]) {
      await raw(path, bytes);
      await alive();
    }
});

test('an address that is none does not end the server', async () => {
  await raw('//', [1, 2, 3]);
  await raw('/ws/events/%', [1, 2, 3], 'ool_session=%');
  await alive();
  assert.doesNotMatch(srv.out.log, /unexpected/);
});

const onDisk = (file: string) => disk(srv.dataDir, id).at(file);
const read = (file: string) => fs.readFileSync(onDisk(file), 'utf8');

test('a file with a very long name can be typed in and saved', async () => {
  const long = `${'a'.repeat(251)}.tex`;
  await ada.call('POST', P('/files'), { path: 'x.tex', content: 'One.\n' });
  await ada.call('POST', P('/rename'), { from: 'x.tex', to: long });
  const { text } = await join(ada, id, long);
  text.insert(0, 'Typed. ');
  await waitFor(() => read(long) === 'Typed. One.\n');
  await alive();
  await assert.rejects(ada.call('POST', P('/files'), { path: `${'é'.repeat(200)}.tex` }), /400.*name is too long/);
  await assert.rejects(ada.call('POST', P('/rename'), { from: long, to: `${'b'.repeat(260)}.tex` }), /400.*name is too long/);
});

test('a write that fails is told, tried again, and loses nothing', async () => {
  await ada.call('POST', P('/files'), { path: 'full.tex', content: 'One.\n' });
  const { text } = await join(ada, id, 'full.tex');
  const { said, close } = await listen(ada, id);
  // A folder in its place makes every write fail, as a full disk would.
  fs.renameSync(onDisk('full.tex'), onDisk('kept.tex'));
  fs.mkdirSync(onDisk('full.tex/in'), { recursive: true });
  text.insert(0, 'Typed. ');
  await waitFor(() => said(/full\.tex is not saved.*Keep this page open/));
  await alive();
  fs.renameSync(onDisk('full.tex'), onDisk('away'));
  fs.renameSync(onDisk('kept.tex'), onDisk('full.tex'));
  await waitFor(() => read('full.tex') === 'Typed. One.\n', 9000);
  await waitFor(() => said(/full\.tex is saved again/));
  close();
});

test('text that could not be written before the server stopped is there when it starts again', async () => {
  await ada.call('POST', P('/files'), { path: 'last.tex', content: 'One.\n' });
  const { text, provider } = await join(ada, id, 'last.tex');
  text.insert(0, 'First. ');
  await waitFor(() => read('last.tex') === 'First. One.\n');
  fs.renameSync(onDisk('last.tex'), onDisk('kept.tex'));
  fs.mkdirSync(onDisk('last.tex/in'), { recursive: true });
  text.insert(0, 'Typed. ');
  await sleep(600);
  provider.destroy();
  assert.equal(await srv.stop(), 0, srv.out.log);
  fs.renameSync(onDisk('last.tex'), onDisk('away2'));
  // Meanwhile the file changed at its other end.
  fs.writeFileSync(onDisk('last.tex'), 'First. One. Two.\n');
  srv = await startProcess({ OPEN_OVERLEAF_DATA_DIR: srv.dataDir, OPEN_OVERLEAF_PORT: String(srv.port) });
  const again = await join(ada, id, 'last.tex');
  assert.equal(again.text.toString(), 'Typed. First. One. Two.\n');
  await waitFor(() => read('last.tex') === 'Typed. First. One. Two.\n');
});

test('the last net: harmless errors pass, others save first, and too many end the server', (t) => {
  t.mock.method(console, 'error', () => {});
  let [saved, gaveUp, clock] = [0, 0, 1e6];
  const stray = strayErrors(
    () => saved++,
    () => gaveUp++,
    () => clock,
  );
  for (let i = 0; i < 100; i++) stray(Object.assign(new Error('gone'), { code: 'ECONNRESET' }));
  assert.deepEqual([saved, gaveUp], [0, 0]);
  for (let i = 0; i < 100; i++) (stray(new TypeError('x')), (clock += 10_000));
  assert.deepEqual([saved, gaveUp], [100, 0]);
  clock += 60_000;
  for (let i = 0; i < 21; i++) stray(undefined);
  assert.equal(gaveUp, 1);
});
