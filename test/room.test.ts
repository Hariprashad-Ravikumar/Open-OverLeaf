import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { Kind, b64, fileName, headerOf, newRoom, open, openRoom, prove, proven, readOnly, seal, signed, type RoomKeys } from '../shared/room.js';
import { CLOSE, isRoom, memoryRelayStore, Relay, type Peer } from '../shared/relay.js';

const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
const none = new Uint8Array();
function peer() {
  const said: any[] = [];
  const got: { type: number; n: number; frame: Uint8Array }[] = [];
  let closed = 0;
  const p: Peer = {
    send: (d) =>
      void (typeof d === 'string'
        ? said.push(JSON.parse(d))
        : got.push({ type: d[0], n: new DataView(d.buffer, d.byteOffset).getUint32(1), frame: d.slice(5) })),
    close: (c) => void (closed = c),
  };
  return { p, said, got, closed: () => closed };
}
/** Someone who comes in and, with the edit link, shows that. */
async function enter(relay: Relay, who: ReturnType<typeof peer>, keys?: RoomKeys, after = 0, epoch: string | null = 'e') {
  relay.join(who.p, after, epoch, 'nonce');
  if (keys) await relay.hear(who.p, JSON.stringify({ edit: await prove(keys, 'nonce') }));
}

test('a link opens the room, and only the edit link can write', async () => {
  const r = await newRoom();
  assert.equal(r.room.length, 43);
  assert.ok(r.edit.length < 92);
  const w = await openRoom(r.room, r.edit);
  const v = await openRoom(r.room, r.read);
  const f = await seal(w, Kind.LOG, none, enc('hi'));
  assert.deepEqual(await open(v, f), enc('hi'));
  await assert.rejects(seal(v, Kind.LOG, none, enc('no')));
  const live = await seal(v, Kind.LIVE, none, enc('cursor'));
  assert.deepEqual(await open(w, live), enc('cursor'));
  assert.equal(await signed(w.verify, live), false);
});

test('a changed frame, another room and half a link are turned away', async () => {
  const [r, q] = [await newRoom(), await newRoom()];
  const w = await openRoom(r.room, r.edit);
  const f = await seal(w, Kind.LOG, enc({ a: 1 }), enc('text'));
  for (const at of [0, 4, 14, 30, f.length - 1]) {
    const bad = f.slice();
    bad[at] ^= 1;
    assert.equal(await open(w, bad), null, `byte ${at}`);
  }
  assert.equal(await open(await openRoom(q.room, q.edit), f), null);
  // The reader's key together with a signing seed of another room.
  await assert.rejects(openRoom(r.room, `w.${r.edit.split('.')[1]}.${q.edit.split('.')[2]}`));
  await assert.rejects(openRoom(r.room, r.edit.slice(0, 50)));
  await assert.rejects(openRoom('x', r.edit));
});

test('two people write, one of them late, and both have the same text', async () => {
  const r = await newRoom();
  const keys = await openRoom(r.room, r.edit);
  const relay = new Relay(r.room, memoryRelayStore('e'));
  const [a, b] = [new Y.Doc(), new Y.Doc()];
  const [pa, pb] = [peer(), peer()];
  await enter(relay, pa, keys);
  a.getText('content').insert(0, 'One. ');
  await relay.hear(pa.p, await seal(keys, Kind.LOG, none, Y.encodeStateAsUpdate(a)));
  await enter(relay, pb, keys);
  for (const g of pb.got) Y.applyUpdate(b, (await open(keys, g.frame))!);
  assert.equal(b.getText('content').toString(), 'One. ');
  const before = Y.encodeStateVector(b);
  b.getText('content').insert(5, 'Two.');
  await relay.hear(pb.p, await seal(keys, Kind.LOG, none, Y.encodeStateAsUpdate(b, before)));
  for (const g of pa.got) Y.applyUpdate(a, (await open(keys, g.frame))!);
  assert.equal(a.getText('content').toString(), 'One. Two.');
  assert.deepEqual(pb.said.at(-1).last, 2);
});

test('the relay takes nothing that is not signed, and passes cursors on', async () => {
  const r = await newRoom();
  const reader = await openRoom(r.room, r.read);
  const store = memoryRelayStore('e');
  const relay = new Relay(r.room, store);
  const [x, y] = [peer(), peer()];
  await enter(relay, x);
  await enter(relay, y);
  const other = await newRoom();
  const forged = await seal(await openRoom(other.room, other.edit), Kind.LOG, none, enc('forged'));
  await relay.hear(x.p, forged);
  assert.equal(store.last(), 0);
  assert.equal(x.said.at(-1).no, 'read-only');
  // Not even a frame that somebody else signed, from someone who can't show that they may write.
  const real = await seal(await openRoom(r.room, r.edit), Kind.LOG, none, enc('real'));
  await relay.hear(x.p, real);
  assert.equal(store.last(), 0);
  await relay.hear(x.p, JSON.stringify({ edit: 'A'.repeat(86) }));
  await relay.hear(x.p, JSON.stringify({ edit: await prove(await openRoom(other.room, other.edit), 'nonce') }));
  await relay.hear(x.p, JSON.stringify({ edit: await prove(await openRoom(r.room, r.edit), 'another') }));
  await relay.hear(x.p, real);
  assert.equal(store.last(), 0);
  await relay.hear(x.p, await seal(reader, Kind.LIVE, none, enc('here')));
  assert.equal(y.got[0].type, 2);
  assert.equal(store.size(), 0);
});

test('a snapshot takes the place of the log, and who comes later still gets everything', async () => {
  const r = await newRoom();
  const keys = await openRoom(r.room, r.edit);
  const store = memoryRelayStore('e');
  const relay = new Relay(r.room, store, { frame: 1e6, room: 1e7, people: 5, tidyAfter: 10, perSecond: 1000 });
  const a = new Y.Doc();
  const pa = peer();
  await enter(relay, pa, keys);
  const ups: Uint8Array[] = [];
  a.on('update', (u: Uint8Array) => ups.push(u));
  for (let i = 0; i < 12; i++) a.getText('content').insert(0, `${i} `);
  for (const u of ups) await relay.hear(pa.p, await seal(keys, Kind.LOG, none, u));
  const { tidy } = pa.said.find((s) => s.tidy);
  assert.equal(tidy, 10);
  const all = Y.encodeStateAsUpdate(a);
  const half = [all.slice(0, 9), all.slice(9)];
  for (const [part, h] of half.entries()) await relay.hear(pa.p, await seal(keys, Kind.SNAPSHOT, enc({ upTo: tidy, part, of: 2 }), h));
  assert.deepEqual(
    [...store.frames(0)].map((f) => f.n),
    [9, 10, 11, 12],
  );
  // The same snapshot again, as someone with a read link could send it.
  await relay.hear(pa.p, await seal(keys, Kind.SNAPSHOT, enc({ upTo: tidy, part: 0, of: 1, drop: ['x'] }), all));
  assert.match(pa.said.at(-1).no, /not-valid/);
  // Someone who had seen everything up to 9 is behind the snapshot and needs both parts.
  const behind = peer();
  relay.join(behind.p, 9, 'e', '');
  assert.deepEqual(
    behind.got.map((g) => g.n),
    [9, 10, 11, 12],
  );
  relay.leave(behind.p);
  const again = [...store.frames(11)][0].frame;
  await relay.hear(pa.p, again);
  assert.equal(store.last(), 12);
  const late = peer();
  relay.join(late.p, 0, 'e', '');
  const stranger = peer();
  relay.join(stranger.p, 12, 'before the relay lost its data', '');
  assert.equal(stranger.got.length, 4, 'a number from another store counts for nothing');
  relay.leave(stranger.p);
  const b = new Y.Doc();
  const parts: Uint8Array[] = [];
  for (const g of late.got) {
    const plain = (await open(keys, g.frame))!;
    if (g.frame[0] === Kind.SNAPSHOT) parts.push(plain);
    else {
      if (parts.length) Y.applyUpdate(b, Uint8Array.from(parts.splice(0).flatMap((p) => [...p])));
      Y.applyUpdate(b, plain);
    }
  }
  assert.equal(b.getText('content').toString(), a.getText('content').toString());
});

test('files travel in parts, and a flood ends the connection', async () => {
  const r = await newRoom();
  const keys = await openRoom(r.room, r.edit);
  const relay = new Relay(r.room, memoryRelayStore('e'), { frame: 1e6, room: 1e7, people: 5, tidyAfter: 100, perSecond: 3 });
  const a = peer();
  await enter(relay, a, keys);
  const id = b64(crypto.getRandomValues(new Uint8Array(32)));
  await relay.hear(a.p, JSON.stringify({ get: id }));
  assert.deepEqual(a.said.at(-1), { none: id });
  for (const part of [0, 1]) await relay.hear(a.p, await seal(keys, Kind.BLOB, enc({ id, part, of: 2 }), enc(part)));
  await relay.hear(a.p, JSON.stringify({ get: id }));
  assert.equal(a.got.length, 2);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(headerOf(a.got[1].frame))), { id, part: 1, of: 2 });
  for (let i = 0; i < 30; i++) await relay.hear(a.p, '{}');
  assert.equal(a.closed(), CLOSE.flood);
});

test('a proof is about one room and one visit, and is no frame', async () => {
  const r = await newRoom();
  const keys = await openRoom(r.room, r.edit);
  const proof = await prove(keys, 'n1');
  assert.ok(await proven(keys.verify, r.room, 'n1', proof));
  assert.ok(!(await proven(keys.verify, r.room, 'n2', proof)));
  // A relay that asks for a proof about the start of a frame gets a signature that fits no frame.
  const body = (await seal(keys, Kind.LOG, none, enc('x'))).slice(0, -64);
  const asked = await prove(keys, String.fromCharCode(...body));
  const made = new Uint8Array([...body, ...Uint8Array.from(atob(asked.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))]);
  assert.equal(await signed(keys.verify, made), false);
  await assert.rejects(prove(await openRoom(r.room, readOnly(r.edit)), 'n1'));
  assert.equal(readOnly(r.edit), r.read);
});

test('the same file has another name in another room, and room names are checked by their letters', async () => {
  const [a, b] = [await newRoom(), await newRoom()];
  const data = enc('picture');
  const name = await fileName(await openRoom(a.room, a.read), data);
  assert.equal(name, await fileName(await openRoom(a.room, a.edit), data));
  assert.notEqual(name, await fileName(await openRoom(b.room, b.edit), data));
  assert.ok(isRoom(a.room));
  for (const bad of ['', 'x', `${a.room}x`, a.room.slice(1), `../${a.room.slice(3)}`, `${a.room.slice(0, 42)}B`]) assert.ok(!isRoom(bad), bad);
});

test('the 31st person is turned away', async () => {
  const r = await newRoom();
  const relay = new Relay(r.room, memoryRelayStore());
  const all = Array.from({ length: 31 }, peer);
  for (const p of all) relay.join(p.p, 0, null, '');
  assert.deepEqual(all.map((p) => p.closed()).filter(Boolean), [CLOSE.people]);
  assert.equal(all[30].got.length + all[30].said.length, 0);
});
