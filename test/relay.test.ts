/** The relay behind a server: sealed frames in and out, and what it refuses. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';
import { CLOSE } from '../shared/relay.js';
import { fileName, Kind, newRoom, open, openRoom, prove, seal, type RoomKeys } from '../shared/room.js';
import { loadConfig } from '../server/src/config.js';
import { addressOf } from '../server/src/relay.js';
import { trusted } from '../server/src/security.js';
import { signedIn, sleep, startServer, waitFor } from './helpers.js';

const enc = (s: string) => new TextEncoder().encode(s);
const none = new Uint8Array();
const stops: (() => unknown)[] = [];
after(async () => {
  for (const s of stops.reverse()) await s();
});
async function relay(extra = {}) {
  const srv = await startServer({ relay: true, ...extra });
  let on = true;
  const stop = async () => on && ((on = false), await srv.stop());
  stops.push(stop);
  return { ...srv, stop, ws: srv.base.replace('http', 'ws') };
}

async function connect(base: string, room: string, keys: RoomKeys | null = null, query = 'from=0', headers = {}) {
  const ws = new WebSocket(`${base}/relay/v1/${room}?${query}`, { headers: { origin: 'https://somewhere.example', ...headers } });
  const said: any[] = [];
  const got: { type: number; n: number; frame: Uint8Array }[] = [];
  const c = {
    ws,
    said,
    got,
    code: 0,
    status: 0,
    last: (k: string) => said.findLast((m) => k in m)?.[k],
    close: () => ws.terminate(),
    send: (d: any) => ws.send(d),
  };
  ws.on('message', (d: Buffer, binary) =>
    binary ? got.push({ type: d[0], n: d.readUInt32BE(1), frame: new Uint8Array(d.subarray(5)) }) : said.push(JSON.parse(String(d))),
  );
  ws.on('close', (code) => (c.code = code));
  ws.on('unexpected-response', (_req, res) => ((c.status = res.statusCode!), ws.terminate()));
  ws.on('error', () => {});
  stops.push(() => ws.terminate());
  await waitFor(() => !!c.last('hello') || !!c.code || !!c.status);
  if (keys && c.last('hello')) {
    const { nonce } = c.last('hello');
    ws.send(JSON.stringify(keys.sign ? { edit: await prove(keys, nonce), readers: keys.readers } : { read: await prove(keys, nonce, 'read') }));
    await waitFor(() => (keys.sign ? c.last('editor') : c.last('ready') !== undefined));
  }
  return c;
}

test('without the switch there is no relay', async () => {
  const srv = await relay({ relay: false });
  const { room } = await newRoom();
  assert.equal((await connect(srv.ws, room)).status, 404);
  assert.equal((await fetch(`${srv.base}/relay/v1/${room}`)).status, 404);
  assert.ok(!fs.existsSync(path.join(srv.dataDir, 'relay.db')));
});

test('two browsers on any web page exchange frames, and a server that starts again still has them', async () => {
  const srv = await relay();
  const r = await newRoom();
  const keys = await openRoom(r.room, r.edit);
  const a = await connect(srv.ws, r.room, keys);
  const reading = await openRoom(r.room, r.read);
  const b = await connect(srv.ws, r.room, reading);
  const frame = await seal(keys, Kind.LOG, none, enc('One.'));
  a.send(frame);
  await waitFor(() => b.got.length === 1 && a.last('stored'));
  assert.deepEqual(await open(reading, b.got[0].frame, Kind.LOG), enc('One.'));
  // A file goes to those who ask for it.
  const id = await fileName(keys, enc('picture'));
  b.send(JSON.stringify({ get: id }));
  await waitFor(() => b.last('none') === id);
  a.send(JSON.stringify({ ask: [id] }));
  await waitFor(() => a.last('lacks')?.[0] === id);
  for (const part of [0, 1]) a.send(await seal(keys, Kind.BLOB, enc(JSON.stringify({ id, part, of: 2 })), enc(`part ${part}`)));
  a.send(JSON.stringify({ ask: [id] }));
  await waitFor(() => a.last('lacks')?.length === 0);
  b.send(JSON.stringify({ get: id }));
  await waitFor(() => b.got.filter((g) => g.type === 3).length === 2);
  // It knows no cookie, and gives none.
  assert.equal((await fetch(`${srv.base}/relay/v1/${r.room}`)).status, 426);
  const epoch = a.last('hello').epoch;
  assert.equal(b.last('hello').epoch, epoch);
  await srv.stop();
  const again = await relay({ dataDir: srv.dataDir });
  const c = await connect(again.ws, r.room, reading);
  await waitFor(() => c.last('ready') === 1);
  assert.equal(c.last('hello').epoch, epoch);
  assert.equal(c.got.length, 1);
  const known = await connect(again.ws, r.room, reading, `from=1&epoch=${epoch}`);
  await waitFor(() => known.last('ready') === 1);
  assert.equal(known.got.length, 0);
});

test('somebody who comes back while their last change is still being checked can go on', async () => {
  const srv = await relay();
  const r = await newRoom();
  const keys = await openRoom(r.room, r.edit);
  const a = await connect(srv.ws, r.room, keys);
  a.send(await seal(keys, Kind.LOG, none, enc('One.')));
  await waitFor(() => a.last('last') === 1);
  const rooms = (srv.relay as any).rooms as Map<string, any>;
  // The relay is slow to look at the next one, and the line is gone before that.
  const busy = rooms.get(r.room);
  const key = await busy.key;
  let go = () => {};
  let asked = false;
  busy.key = { then: (done: (k: unknown) => void) => ((asked = true), (go = () => done(key))) };
  a.send(await seal(keys, Kind.LOG, none, enc('Two.')));
  await waitFor(() => asked);
  a.close();
  await waitFor(() => !busy.people);
  await sleep(20);
  const coming = connect(srv.ws, r.room, keys, `from=1&epoch=${a.last('hello').epoch}`);
  await sleep(100);
  busy.key = Promise.resolve(key);
  go();
  const b = await coming;
  b.send(await seal(keys, Kind.LOG, none, enc('Three.')));
  await waitFor(() => b.last('last') === 3);
  assert.equal(b.last('no'), undefined);
  assert.deepEqual(
    b.got.map((g) => g.n),
    [2],
  );
  // And a room that everybody left is let go.
  b.close();
  await waitFor(() => !rooms.size);
});

test('what is no room, has no signature or comes from another room is refused', async () => {
  const srv = await relay();
  const [r, q] = [await newRoom(), await newRoom()];
  for (const bad of ['x', `${r.room}x`, '..%2f..%2fetc', encodeURIComponent('é'.repeat(20))]) assert.equal((await connect(srv.ws, bad)).status, 404, bad);
  const keys = await openRoom(r.room, r.edit);
  const other = await openRoom(q.room, q.edit);
  const reader = await connect(srv.ws, r.room, await openRoom(r.room, r.read));
  const real = await seal(keys, Kind.LOG, none, enc('real'));
  reader.send(real);
  await waitFor(() => reader.last('no') === 'read-only');
  const writer = await connect(srv.ws, r.room, keys);
  writer.send(await seal(other, Kind.LOG, none, enc('other')));
  await waitFor(() => writer.last('no') === 'read-only');
  const changed = real.slice();
  changed[20] ^= 1;
  writer.said.length = 0;
  writer.send(changed);
  await waitFor(() => writer.last('no') === 'read-only');
  writer.send(real);
  await waitFor(() => writer.last('last') === 1);
  assert.equal(reader.got.length, 1);
  // Nothing is made for a room that nobody wrote into.
  const db = new DatabaseSync(path.join(srv.dataDir, 'relay.db'));
  await connect(srv.ws, q.room);
  assert.deepEqual(
    (db.prepare('SELECT room FROM rooms').all() as any[]).map((x) => x.room),
    [r.room],
  );
  db.close();
  // Too large for one message ends the connection.
  writer.send(new Uint8Array(1_300_000));
  await waitFor(() => writer.code !== 0);
});

test('a room goes after a month, the relay has a size, and one address makes only so many rooms', async () => {
  const srv = await relay({ relayMax: 3000 });
  const rooms: string[] = [];
  const make = async (size: number) => {
    const r = await newRoom();
    const keys = await openRoom(r.room, r.edit);
    const c = await connect(srv.ws, r.room, keys);
    c.send(await seal(keys, Kind.LOG, none, new Uint8Array(size)));
    await waitFor(() => c.last('stored') || c.last('no'));
    rooms.push(r.room);
    c.close();
    return c.last('no') ?? 'stored';
  };
  assert.equal(await make(2000), 'stored');
  assert.equal(await make(2000), 'not-stored');
  const { db } = srv.relay!;
  db.sweep(Date.now() + 1);
  assert.deepEqual([...db.room(rooms[0], () => {}).frames(0)], []);
  const answers: string[] = [];
  for (let i = 0; i < 10; i++) answers.push(await make(10));
  assert.equal(answers.filter((x) => x === 'stored').length, 8);
  assert.equal(answers.at(-1), 'too-many-rooms');
});

test('one address has so many connections and no more, and only a proxy that is trusted says who comes', async () => {
  const srv = await relay();
  const rooms = [(await newRoom()).room, (await newRoom()).room, (await newRoom()).room];
  const [room] = rooms;
  const all = await Promise.all(Array.from({ length: 64 }, (_, i) => connect(srv.ws, rooms[i % 3])));
  assert.equal(all.filter((c) => c.last('hello')).length, 64);
  const late = await connect(srv.ws, room);
  await waitFor(() => late.code === CLOSE.busy);
  const elsewhere = await connect(srv.ws, room, null, 'from=0', { 'x-forwarded-for': '203.0.113.9' });
  assert.ok(elsewhere.last('hello'));
  const req = (remoteAddress: string, forwarded?: string) => ({ socket: { remoteAddress }, headers: { 'x-forwarded-for': forwarded } }) as any;
  const local = trusted([]);
  assert.equal(addressOf(req('127.0.0.1', '1.2.3.4, 203.0.113.9'), local), '203.0.113.9');
  assert.equal(addressOf(req('198.51.100.1', '1.2.3.4'), local), '198.51.100.1', 'from outside, nobody can name another address');
  assert.equal(addressOf(req('127.0.0.1'), local), '127.0.0.1');
  // In a container, a proxy on the same machine has an address of the container's network.
  assert.equal(addressOf(req('::ffff:172.18.0.1', '203.0.113.9'), local), '172.18.0.1');
  const { trustProxy } = loadConfig({ OPEN_OVERLEAF_TRUST_PROXY: '172.16.0.0/12, 10.0.0.7' });
  const named = trusted(trustProxy);
  assert.equal(addressOf(req('::ffff:172.18.0.1', '1.2.3.4, 203.0.113.9'), named), '203.0.113.9');
  assert.equal(addressOf(req('10.0.0.7', '203.0.113.9'), named), '203.0.113.9');
  assert.equal(addressOf(req('10.0.0.8', '203.0.113.9'), named), '10.0.0.8');
  assert.throws(() => trusted(['caddy']), /caddy/);
  // One line has all addresses that begin alike.
  assert.equal(addressOf(req('2001:db8:1:2::5'), local), addressOf(req('2001:0db8:1:2:ffff:1:2:3'), local));
  assert.notEqual(addressOf(req('2001:db8:1:2::5'), local), addressOf(req('2001:db8:1:3::5'), local));
});

test('people who ask for much and read nothing fill no memory and keep nobody out', async () => {
  const srv = await relay();
  const r = await newRoom();
  const keys = await openRoom(r.room, r.edit);
  const a = await connect(srv.ws, r.room, keys);
  const big = new Uint8Array(1_000_000);
  for (let i = 0; i < 60; i++) a.send(await seal(keys, Kind.LOG, none, big));
  await waitFor(() => a.last('last') === 60, 20_000);
  a.close();
  const deaf = [];
  for (let i = 0; i < 12; i++) {
    const c = await connect(srv.ws, r.room);
    c.ws.pause();
    c.send(JSON.stringify({ read: await prove(keys, c.last('hello').nonce, 'read') }));
    deaf.push(c);
  }
  await sleep(1500);
  assert.ok(srv.relay!.waiting > 1_000_000, 'they are being sent something');
  assert.ok(srv.relay!.waiting < 50 * 1024 * 1024, `${srv.relay!.waiting} bytes wait`);
  // Somebody else at the same address, and one from elsewhere, get everything.
  for (const headers of [{}, { 'x-forwarded-for': '203.0.113.9' }]) {
    const c = await connect(srv.ws, r.room, null, 'from=0', headers);
    c.send(JSON.stringify({ read: await prove(keys, c.last('hello').nonce, 'read') }));
    await waitFor(() => c.last('ready') === 60, 20_000);
    assert.equal(c.got.length, 60);
    c.close();
  }
  // An answer to a ping is no sign that they read.
  srv.relay!.endStalled(Date.now() + 1);
  await waitFor(() => srv.relay!.waiting === 0);
});

test('the rest of the server still asks where a page comes from', async () => {
  const srv = await relay();
  const ada = await signedIn(srv.base);
  const { id } = await ada.call('POST', '/api/projects', { name: 'P', template: 'blank' });
  const ws = new WebSocket(`${srv.ws}/ws/events/${id}`, { headers: { cookie: ada.cookie, origin: 'https://somewhere.example' } });
  let failed = false;
  ws.on('error', () => (failed = true));
  await waitFor(() => failed);
});
