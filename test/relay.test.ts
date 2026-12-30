/** The relay behind a server: sealed frames in and out, and what it refuses. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';
import { CLOSE } from '../shared/relay.js';
import { fileName, Kind, newRoom, open, openRoom, prove, seal, type RoomKeys } from '../shared/room.js';
import { addressOf } from '../server/src/relay.js';
import { signedIn, startServer, waitFor } from './helpers.js';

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
    ws.send(JSON.stringify({ edit: await prove(keys, c.last('hello').nonce) }));
    await waitFor(() => c.last('editor'));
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
  const b = await connect(srv.ws, r.room);
  const frame = await seal(keys, Kind.LOG, none, enc('One.'));
  a.send(frame);
  await waitFor(() => b.got.length === 1 && a.last('stored'));
  assert.deepEqual(await open(await openRoom(r.room, r.read), b.got[0].frame), enc('One.'));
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
  const c = await connect(again.ws, r.room);
  await waitFor(() => c.last('ready') === 1);
  assert.equal(c.last('hello').epoch, epoch);
  assert.equal(c.got.length, 1);
  const known = await connect(again.ws, r.room, null, `from=1&epoch=${epoch}`);
  await waitFor(() => known.last('ready') === 1);
  assert.equal(known.got.length, 0);
});

test('what is no room, has no signature or comes from another room is refused', async () => {
  const srv = await relay();
  const [r, q] = [await newRoom(), await newRoom()];
  for (const bad of ['x', `${r.room}x`, '..%2f..%2fetc', encodeURIComponent('é'.repeat(20))]) assert.equal((await connect(srv.ws, bad)).status, 404, bad);
  const keys = await openRoom(r.room, r.edit);
  const other = await openRoom(q.room, q.edit);
  const reader = await connect(srv.ws, r.room);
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
  const after = await connect(srv.ws, rooms[0]);
  await waitFor(() => after.last('ready') === 0);
  const answers: string[] = [];
  for (let i = 0; i < 10; i++) answers.push(await make(10));
  assert.equal(answers.filter((x) => x === 'stored').length, 8);
  assert.equal(answers.at(-1), 'too-many-rooms');
});

test('the 21st connection from one address is turned away, and a proxy on this machine says who comes', async () => {
  const srv = await relay();
  const { room } = await newRoom();
  const all = await Promise.all(Array.from({ length: 20 }, () => connect(srv.ws, room)));
  assert.ok(all.every((c) => c.last('hello')));
  const late = await connect(srv.ws, room);
  await waitFor(() => late.code === CLOSE.busy);
  const elsewhere = await connect(srv.ws, room, null, 'from=0', { 'x-forwarded-for': '203.0.113.9' });
  assert.ok(elsewhere.last('hello'));
  const req = (remoteAddress: string, forwarded?: string) => ({ socket: { remoteAddress }, headers: { 'x-forwarded-for': forwarded } }) as any;
  assert.equal(addressOf(req('127.0.0.1', '1.2.3.4, 203.0.113.9')), '203.0.113.9');
  assert.equal(addressOf(req('198.51.100.1', '1.2.3.4')), '198.51.100.1', 'from outside, nobody can name another address');
  assert.equal(addressOf(req('127.0.0.1')), '127.0.0.1');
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
