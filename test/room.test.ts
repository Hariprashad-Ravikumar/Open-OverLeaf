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
  let wait: Promise<void> | null = null;
  const p: Peer = {
    send: (d) =>
      void (typeof d === 'string'
        ? said.push(JSON.parse(d))
        : got.push({ type: d[0], n: new DataView(d.buffer, d.byteOffset).getUint32(1), frame: d.slice(5) })),
    wait: () => wait,
    close: (c) => void (closed = c),
  };
  return { p, said, got, closed: () => closed, hold: (w: Promise<void> | null) => (wait = w) };
}
/** Someone who comes and, with a link, shows that. */
async function enter(relay: Relay, who: ReturnType<typeof peer>, keys?: RoomKeys, after = 0, epoch: string | null = 'e') {
  relay.join(who.p, after, epoch, 'nonce');
  if (keys?.sign) await relay.hear(who.p, JSON.stringify({ edit: await prove(keys, 'nonce'), readers: keys.readers }));
  else if (keys) await relay.hear(who.p, JSON.stringify({ read: await prove(keys, 'nonce', 'read') }));
}

test('a link opens the room, and only the edit link can write', async () => {
  const r = await newRoom();
  assert.equal(r.room.length, 43);
  assert.ok(r.edit.length < 92);
  const w = await openRoom(r.room, r.edit);
  const v = await openRoom(r.room, r.read);
  const f = await seal(w, Kind.LOG, none, enc('hi'));
  assert.deepEqual(await open(v, f, Kind.LOG), enc('hi'));
  await assert.rejects(seal(v, Kind.LOG, none, enc('no')));
  const live = await seal(v, Kind.LIVE, none, enc('cursor'));
  assert.deepEqual(await open(w, live, Kind.LIVE), enc('cursor'));
  assert.equal(await open(w, live, Kind.LOG, Kind.SNAPSHOT, Kind.BLOB), null, 'nobody takes a frame without a signature for one that is kept');
  assert.equal(await signed(w.verify, live), false);
});

test('a changed frame, another room and half a link are turned away', async () => {
  const [r, q] = [await newRoom(), await newRoom()];
  const w = await openRoom(r.room, r.edit);
  const f = await seal(w, Kind.LOG, enc({ a: 1 }), enc('text'));
  for (const at of [0, 4, 14, 30, f.length - 1]) {
    const bad = f.slice();
    bad[at] ^= 1;
    assert.equal(await open(w, bad, Kind.LOG, Kind.SNAPSHOT, Kind.BLOB, Kind.LIVE), null, `byte ${at}`);
  }
  assert.equal(await open(await openRoom(q.room, q.edit), f, Kind.LOG), null);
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
  for (const g of pb.got) Y.applyUpdate(b, (await open(keys, g.frame, Kind.LOG, Kind.SNAPSHOT))!);
  assert.equal(b.getText('content').toString(), 'One. ');
  const before = Y.encodeStateVector(b);
  b.getText('content').insert(5, 'Two.');
  await relay.hear(pb.p, await seal(keys, Kind.LOG, none, Y.encodeStateAsUpdate(b, before)));
  for (const g of pa.got) Y.applyUpdate(a, (await open(keys, g.frame, Kind.LOG, Kind.SNAPSHOT))!);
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
  const ada = await openRoom(r.room, r.edit);
  await enter(relay, y, ada);
  const other = await newRoom();
  const forged = await seal(await openRoom(other.room, other.edit), Kind.LOG, none, enc('forged'));
  await relay.hear(x.p, forged);
  assert.equal(store.last(), 0);
  assert.equal(x.said.at(-1).no, 'read-only');
  // Not even a frame that somebody else signed, from someone who can't show that they may write.
  const real = await seal(await openRoom(r.room, r.edit), Kind.LOG, none, enc('real'));
  await relay.hear(x.p, real);
  assert.equal(store.last(), 0);
  const { readers } = ada;
  await relay.hear(x.p, JSON.stringify({ edit: 'A'.repeat(86), readers }));
  await relay.hear(x.p, JSON.stringify({ edit: await prove(await openRoom(other.room, other.edit), 'nonce'), readers }));
  await relay.hear(x.p, JSON.stringify({ edit: await prove(ada, 'another'), readers }));
  await relay.hear(x.p, JSON.stringify({ edit: await prove(ada, 'nonce', 'read'), readers }));
  await relay.hear(x.p, real);
  assert.equal(store.last(), 0);
  // Someone with the link to read is heard, once there is something to read.
  await relay.hear(x.p, JSON.stringify({ read: await prove(reader, 'nonce', 'read') }));
  assert.equal(x.said.at(-1).ready, 0);
  await relay.hear(x.p, await seal(reader, Kind.LIVE, none, enc('here')));
  assert.equal(y.got.length, 0);
  await relay.hear(y.p, real);
  await relay.hear(x.p, 'ping');
  assert.deepEqual(
    x.got.map((g) => [g.type, g.n]),
    [[1, 1]],
  );
  await relay.hear(x.p, await seal(reader, Kind.LIVE, none, enc('here')));
  assert.equal(y.got[0].type, 2);
  await relay.hear(x.p, await seal(ada, Kind.LOG, none, enc('by a reader')));
  assert.equal(x.said.at(-1).no, 'read-only');
  assert.equal(store.last(), 1);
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
  await enter(relay, behind, keys, 9);
  assert.deepEqual(
    behind.got.map((g) => g.n),
    [9, 10, 11, 12],
  );
  relay.leave(behind.p);
  const again = [...store.frames(11)][0].frame;
  await relay.hear(pa.p, again);
  assert.equal(store.last(), 12);
  const late = peer();
  await enter(relay, late, keys);
  const stranger = peer();
  await enter(relay, stranger, keys, 12, 'before the relay lost its data');
  assert.equal(stranger.got.length, 4, 'a number from another store counts for nothing');
  relay.leave(stranger.p);
  const b = new Y.Doc();
  const parts: Uint8Array[] = [];
  for (const g of late.got) {
    const plain = (await open(keys, g.frame, Kind.LOG, Kind.SNAPSHOT))!;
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

test('the 31st person is turned away, and people without a link take no seat', async () => {
  const r = await newRoom();
  const keys = await openRoom(r.room, r.edit);
  const relay = new Relay(r.room, memoryRelayStore());
  const strangers = Array.from({ length: 40 }, peer);
  for (const p of strangers) await enter(relay, p);
  assert.equal(strangers.filter((p) => p.closed() === CLOSE.busy).length, 10, 'the first of too many strangers make way');
  const all = Array.from({ length: 31 }, peer);
  for (const p of all) await enter(relay, p, keys);
  assert.deepEqual(all.map((p) => p.closed()).filter(Boolean), [CLOSE.people]);
  assert.equal(all[30].got.length + all[30].said.length, 1, 'nothing but the greeting');
});

test('someone with nothing but the name of a room learns nothing, is heard by nobody and is sent away', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = await newRoom();
  const keys = await openRoom(r.room, r.edit);
  const relay = new Relay(r.room, memoryRelayStore('e'));
  const [ada, eve] = [peer(), peer()];
  await enter(relay, ada, keys);
  await enter(relay, eve);
  await relay.hear(ada.p, await seal(keys, Kind.LOG, none, enc('text')));
  const old = await seal(keys, Kind.LIVE, none, enc('ada was here'));
  await relay.hear(ada.p, old);
  const heard = ada.got.length + ada.said.length;
  // Not even with a frame that is real, and that they got from somewhere.
  await relay.hear(eve.p, old);
  await relay.hear(eve.p, new Uint8Array(32_000).fill(4));
  await relay.hear(eve.p, JSON.stringify({ ask: ['A'.repeat(43)] }));
  await relay.hear(eve.p, JSON.stringify({ get: 'A'.repeat(43) }));
  await relay.hear(eve.p, JSON.stringify({ read: await prove(await openRoom(r.room, `r.${b64(new Uint8Array(32))}`), 'nonce', 'read') }));
  assert.equal(ada.got.length + ada.said.length, heard);
  assert.equal(eve.got.length, 0);
  assert.deepEqual(
    eve.said.map((s) => Object.keys(s)[0]),
    ['hello', 'no', 'no', 'no'],
  );
  assert.equal(eve.said.at(-1).no, 'other-key');
  t.mock.timers.tick(20_000);
  assert.equal(eve.closed(), CLOSE.strange);
  assert.equal(ada.closed(), 0);
});

test('a link to edit with a changed content key is turned away at the door', async () => {
  const r = await newRoom();
  const keys = await openRoom(r.room, r.edit);
  const relay = new Relay(r.room, memoryRelayStore('e'));
  const [ada, bob] = [peer(), peer()];
  await enter(relay, ada, keys);
  await relay.hear(ada.p, await seal(keys, Kind.LOG, none, enc('text')));
  const [w, , seed] = r.edit.split('.');
  await enter(relay, bob, await openRoom(r.room, `${w}.${b64(new Uint8Array(32))}.${seed}`));
  assert.equal(bob.said.at(-1).no, 'other-key');
  assert.equal(bob.got.length, 0);
});

test('someone on a slow line gets no more than it takes, and in the end everything', async () => {
  const r = await newRoom();
  const keys = await openRoom(r.room, r.edit);
  const relay = new Relay(r.room, memoryRelayStore('e'), { perSecond: 1000 });
  const [ada, bob] = [peer(), peer()];
  await enter(relay, ada, keys);
  const frames: Uint8Array[] = [];
  const log = async (n: number) => {
    for (let i = 0; i < n; i++) await relay.hear(ada.p, (frames[frames.length] = await seal(keys, Kind.LOG, none, enc(frames.length))));
  };
  await log(20);
  let go = () => {};
  const slow = () => bob.hold(new Promise<void>((done) => (go = done)));
  slow();
  await enter(relay, bob, keys);
  assert.equal(bob.got.length, 1);
  await log(5);
  await relay.hear(ada.p, await seal(keys, Kind.LIVE, none, enc('cursor')));
  assert.equal(bob.got.length, 1, 'what is new waits too');
  bob.hold(null);
  go();
  await relay.hear(bob.p, 'ping');
  assert.deepEqual(
    bob.got.map((g) => g.n),
    frames.map((_, i) => i + 1),
  );
  assert.equal(bob.said.filter((s) => 'ready' in s).length, 1);
  // The line gets slow later, and a snapshot comes in between.
  slow();
  await log(3);
  const at = bob.got.length;
  for (const part of [0, 1]) await relay.hear(ada.p, await seal(keys, Kind.SNAPSHOT, enc({ upTo: 28, part, of: 2, id: 'x' }), enc('all')));
  await log(1);
  bob.hold(null);
  go();
  await relay.hear(bob.p, 'ping');
  assert.deepEqual(
    bob.got.slice(at).map((g) => g.n),
    [27, 28, 29],
  );
});

test('a room full of replaced pictures asks for a snapshot, and has room again', async () => {
  const r = await newRoom();
  const keys = await openRoom(r.room, r.edit);
  const store = memoryRelayStore('e');
  const relay = new Relay(r.room, store, { room: 100_000, perSecond: 1e6 });
  const a = peer();
  await enter(relay, a, keys);
  const id = () => b64(crypto.getRandomValues(new Uint8Array(32)));
  const names: string[] = [];
  for (let i = 0; i < 12; i++) {
    names.push(id());
    await relay.hear(a.p, await seal(keys, Kind.BLOB, enc({ id: names[i], part: 0, of: 1 }), new Uint8Array(12_000)));
    await relay.hear(a.p, await seal(keys, Kind.LOG, none, enc(`fig.png is now ${names[i]}`)));
  }
  const tidy = a.said.findLast((s) => s.tidy)?.tidy;
  assert.ok(tidy, 'long before 400 changes');
  assert.ok(a.said.some((s) => s.no === 'full'));
  const held = names.filter((n) => store.holds(n));
  await relay.hear(a.p, await seal(keys, Kind.SNAPSHOT, enc({ upTo: store.last(), part: 0, of: 1, id: 'x', drop: held.slice(0, -1) }), enc('all')));
  assert.ok(a.said.at(-1).stored);
  assert.ok(store.size() < 20_000);
  await relay.hear(a.p, await seal(keys, Kind.LOG, none, enc('and on')));
  assert.ok(a.said.at(-1).stored);
});

test('two snapshots at once: the first goes on, and the other hears that it is not taken', async () => {
  const r = await newRoom();
  const keys = await openRoom(r.room, r.edit);
  const store = memoryRelayStore('e');
  const relay = new Relay(r.room, store);
  const [a, b] = [peer(), peer()];
  await enter(relay, a, keys);
  await enter(relay, b, keys);
  for (let i = 0; i < 3; i++) await relay.hear(a.p, await seal(keys, Kind.LOG, none, enc(i)));
  const part = (id: string, k: number) => seal(keys, Kind.SNAPSHOT, enc({ upTo: 3, part: k, of: 2, id }), enc('all'));
  await relay.hear(a.p, await part('a', 0));
  await relay.hear(b.p, await part('b', 0));
  assert.equal(b.said.at(-1).no, 'not-stored');
  await relay.hear(a.p, await part('a', 1));
  assert.equal(a.said.at(-1).stored.length, 2);
  assert.equal(store.tidied(), 3);
});

test('a room can not be named after a key that fits every signature', () => {
  const point = (hex: string) => b64(Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16)));
  assert.ok(!isRoom(point(`01${'00'.repeat(31)}`)));
  assert.ok(!isRoom(point('00'.repeat(32))));
  assert.ok(!isRoom(point(`${'00'.repeat(31)}80`)));
  assert.ok(!isRoom(point(`ec${'ff'.repeat(30)}7f`)));
  assert.ok(!isRoom(point('c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa')));
});
