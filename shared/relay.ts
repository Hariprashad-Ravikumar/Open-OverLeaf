/**
 * A relay that passes on sealed frames and keeps the ones it is told to keep. It can't open them. The same class runs
 * behind a WebSocket of the Open-OverLeaf server and in a Cloudflare Durable Object.
 *
 * Client to relay: a frame of room.ts as it is, or a line of JSON:
 *   {"edit":"<proof>","readers":"<key>"}  shows that this client may write (see `prove`), and by which key those who read are known
 *   {"read":"<proof>"}              shows that this client may read. Without one of the two nothing is sent or taken
 *   {"get":"<file>"}                asks for a file
 *   {"ask":["<file>"]}              asks which of these files the relay lacks
 *   ping                            the relay says pong
 * Relay to client: JSON lines, or [type (1)] [number (4, big endian)] [frame]:
 *   {"hello":{"epoch":"<id>","nonce":"<id>"}}  first, always. A new epoch means that the relay starts from nothing
 *   type 1  a kept frame and its number, in order
 *   type 2  a frame that is not kept
 *   type 3  a part of a file someone asked for
 *   {"ready":n}                     everything up to n was sent
 *   {"editor":true}                 the proof about writing was right
 *   {"stored":["<id>"],"last":n}    frames of this client that are on disk now, by the first 8 bytes of their signature.
 *                                   For a LOG frame n is its own number. For others it says nothing about what this client has
 *   {"tidy":n}                      asks this client for a snapshot of everything up to n
 *   {"none":"<file>"}, {"lacks":["<file>"]}
 *   {"no":"<why>","id":"<id>"}      a frame was not taken. Why is one of `Refusal`
 */
import { b64, headerOf, isKey, Kind, kindOf, proven, roomKey, signed } from './room.js';

export interface RelayStore {
  /** Kept frames with a number above `after`, in order. */
  frames(after: number): Iterable<{ n: number; frame: Uint8Array }>;
  last(): number;
  /** Whether a kept frame has this id (see `idOf`). */
  has(id: string): boolean;
  size(): number;
  /** The number up to which the newest snapshot stands for everything, 0 before the first one. `write` sets it with `dropUpTo`. */
  tidied(): number;
  /** Stays the same for as long as this store has what it was given. */
  epoch(): string;
  /** The key by which those who read are known, once somebody wrote something. */
  readers(): string | null;
  /** Everything in one step, or nothing. */
  write(change: RelayChange): void;
  blob(id: string): Iterable<Uint8Array> | null;
  /** Whether `blob` would find all of it. */
  holds(id: string): boolean;
}
export interface RelayChange {
  add?: { n: number; frame: Uint8Array }[];
  dropUpTo?: number;
  blobs?: { id: string; part: number; of: number; frame: Uint8Array }[];
  dropBlobs?: string[];
  readers?: string;
}
export interface Peer {
  /** False when nobody is there to hear it any more. */
  send(data: string | Uint8Array): boolean | void;
  /** Something to wait for while more is on its way to it than the relay wants to hold in memory. */
  wait?(): Promise<void> | null;
  close(code: number, why: string): void;
}
export type Refusal = 'large' | 'read-only' | 'other-key' | 'full' | 'not-valid' | 'not-stored' | 'spent' | 'too-many-rooms';
/** What a relay closes a connection with. */
export const CLOSE = { flood: 4429, people: 4430, busy: 4431, spent: 4432, strange: 4433 } as const;
export const LIMITS = { frame: 1_100_000, live: 32_000, room: 100 * 1024 * 1024, people: 30, tidyAfter: 400, perSecond: 40 };
const MB = 1024 * 1024;

export const isRoom = isKey;
export const isFileName = (s: unknown): s is string => typeof s === 'string' && /^[\w-]{43}$/.test(s);

const numbered = (type: number, n: number, frame: Uint8Array) => {
  const out = new Uint8Array(5 + frame.length);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, n);
  out.set(frame, 5);
  return out;
};
/** What a frame is known by. */
export const idOf = (frame: Uint8Array) => b64(frame.subarray(-64, -56));
const text = (b: Uint8Array) => new TextDecoder().decode(b);
const whole = (n: unknown, from: number, to: number): n is number => Number.isInteger(n) && (n as number) >= from && (n as number) <= to;
function json(s: string): Record<string, unknown> {
  try {
    const o = JSON.parse(s);
    return o && typeof o === 'object' ? o : {};
  } catch {
    return {};
  }
}

/** What a relay has to remember of a connection while it sleeps. */
export interface Seat {
  /** What the proof has to be about. */
  nonce: string;
  /** Someone who has shown nothing yet is told nothing and heard by nobody. */
  role: 'stranger' | 'reader' | 'writer';
  /** What they had when they came. */
  after: number;
  epoch: string | null;
  /** From a writer: the key of those who read. */
  readers?: string;
  /** From someone who may read, for as long as nobody has written anything. */
  proof?: string;
}
interface Place extends Seat {
  left: number;
  at: number;
  /** The last kept frame that was sent to them, and whether they are being sent what they lack. */
  sent: number;
  behind: boolean;
  ready: boolean;
  /** Files they wait for. */
  files: string[];
  timer?: ReturnType<typeof setTimeout>;
}
/** How long someone may stay without showing that they have a link. */
const STRANGER = 15_000;
const SNAPSHOT_TIME = 60_000;

export class Relay {
  private peers = new Map<Peer, Place>();
  private key: Promise<CryptoKey>;
  private line: Promise<unknown> = Promise.resolve();
  /** The parts of a snapshot that is on its way. */
  private parts: { of: string; from: Peer; at: number; have: Map<number, Uint8Array> } | null = null;
  private asked = 0;
  /** The number for which a snapshot was asked for because there was no room, and when. */
  private pressed = { n: 0, at: 0 };
  /** How much there was after the last snapshot. */
  private lightest = 0;
  /** Told what to remember of somebody, for a relay that sleeps. */
  seated: (peer: Peer, seat: Seat) => void = () => {};
  /** Why a store refused, where it is known. */
  why: (e: unknown) => Refusal = () => 'not-stored';

  constructor(
    readonly room: string,
    private store: RelayStore,
    private limits: Partial<typeof LIMITS> = LIMITS,
  ) {
    this.limits = { ...LIMITS, ...limits };
    this.key = roomKey(room);
    this.key.catch(() => {});
  }

  /** Everybody who is connected, strangers too. */
  get people() {
    return this.peers.size;
  }

  private get max() {
    return this.limits as typeof LIMITS;
  }

  /** Greets someone. What came after the number they have is sent once they have shown that they have a link. */
  join(peer: Peer, after: number, epoch: string | null, nonce: string) {
    const strangers = [...this.peers].filter(([, s]) => s.role === 'stranger');
    // Whoever has a link shows it at once, so those who came first have had their time.
    if (strangers.length >= this.max.people) this.dismiss(strangers[0][0], CLOSE.busy, 'Try again later');
    const place = this.adopt(peer, { nonce, role: 'stranger', after, epoch });
    place.timer = setTimeout(() => !place.proof && this.dismiss(peer, CLOSE.strange, 'No proof came'), STRANGER);
    (place.timer as { unref?: () => void }).unref?.();
    this.seated(peer, this.seatOf(peer)!);
    peer.send(JSON.stringify({ hello: { epoch: this.store.epoch(), nonce } }));
  }

  /** The same without a greeting, for a relay that slept while its connections stayed open. */
  adopt(peer: Peer, seat: Seat): Place {
    const place: Place = {
      ...seat,
      left: this.max.perSecond * 5,
      at: Date.now(),
      sent: this.store.last(),
      behind: false,
      ready: seat.role !== 'stranger',
      files: [],
    };
    this.peers.set(peer, place);
    return place;
  }
  seatOf(peer: Peer): Seat | null {
    const s = this.peers.get(peer);
    return s ? { nonce: s.nonce, role: s.role, after: s.after, epoch: s.epoch, readers: s.readers, proof: s.proof } : null;
  }

  leave(peer: Peer) {
    const timer = this.peers.get(peer)?.timer;
    if (timer) clearTimeout(timer);
    this.peers.delete(peer);
    if (this.parts?.from === peer) this.parts = null;
  }
  private dismiss(peer: Peer, code: number, why: string) {
    if (!this.peers.has(peer)) return;
    this.leave(peer);
    peer.close(code, why);
  }

  /** Lets someone in who has shown that they have a link, and sends what they lack. */
  private admit(peer: Peer, place: Place, role: 'reader' | 'writer') {
    if (place.role === 'stranger') {
      const inside = [...this.peers.values()].filter((s) => s.role !== 'stranger').length;
      if (inside >= this.max.people) return this.dismiss(peer, CLOSE.people, 'This project has as many people in it as it takes');
    }
    if (place.timer) clearTimeout(place.timer);
    const before = place.role;
    place.role = role;
    delete place.proof;
    this.seated(peer, this.seatOf(peer)!);
    if (role === 'writer') peer.send(JSON.stringify({ editor: true }));
    if (before !== 'stranger') return;
    const { epoch, after } = place;
    // A number from before the relay lost its data says nothing. The parts of a snapshot are only of use together, so
    // whoever is behind it gets all of them.
    place.sent = epoch !== this.store.epoch() || !whole(after, 0, this.store.last()) ? 0 : after;
    this.feed(peer, place).catch(() => {});
  }
  /** Sends the kept frames that somebody lacks, no faster than their line takes them. */
  private async feed(peer: Peer, place: Place) {
    place.behind = true;
    let tidied = -1;
    for (;;) {
      if (this.peers.get(peer) !== place) return;
      if (this.store.tidied() !== tidied) {
        tidied = this.store.tidied();
        if (place.sent < tidied) place.sent = 0;
      }
      let next: { n: number; frame: Uint8Array } | undefined;
      for (next of this.store.frames(place.sent)) break;
      if (!next || next.n <= place.sent) break;
      if (peer.send(numbered(1, next.n, next.frame)) === false) return;
      place.sent = next.n;
      const wait = peer.wait?.();
      if (wait) await wait;
    }
    place.behind = false;
    if (place.ready) return;
    place.ready = true;
    peer.send(JSON.stringify({ ready: this.store.last() }));
  }

  /** One at a time, so that the numbers and what others see have the same order. */
  hear(peer: Peer, data: string | Uint8Array): Promise<void> {
    const next = this.line
      .then(() => this.take(peer, data))
      .catch((e) => void peer.send(JSON.stringify({ no: this.why(e), ...(typeof data !== 'string' && { id: idOf(data) }) })));
    this.line = next;
    return next;
  }

  /** Done when everything that was heard is dealt with, also from those who left. */
  async quiet() {
    for (let line; line !== this.line;) await (line = this.line);
  }

  private async take(peer: Peer, data: string | Uint8Array): Promise<void> {
    const seat = this.peers.get(peer);
    if (!seat) return;
    const now = Date.now();
    seat.left = Math.min(this.max.perSecond * 5, seat.left + ((now - seat.at) / 1000) * this.max.perSecond) - 1;
    seat.at = now;
    if (seat.left < 0) {
      return this.dismiss(peer, CLOSE.flood, 'Too much at once');
    }
    if (typeof data === 'string') return this.question(peer, seat, data);
    const no = (why: Refusal) => void peer.send(JSON.stringify({ no: why, id: idOf(data) }));
    if (data.length < 31 || data.length > this.max.frame) return no('large');
    // Without this, anyone who learns the name of a room could speak to the people in it.
    if (seat.role === 'stranger') return no('read-only');
    if (kindOf(data) === Kind.LIVE) return data.length > this.max.live ? undefined : this.whisper(peer, numbered(2, 0, data));
    // The proof keeps someone who may only read from filling the room with frames that others signed long ago.
    if (seat.role !== 'writer' || !(await signed(await this.key, data))) return no('read-only');
    // Text goes on for a while when pictures have filled the room, and so does the news that somebody took one out.
    const room = kindOf(data) === Kind.LOG ? this.max.room * 1.05 : this.max.room;
    if (this.store.size() + data.length > room && kindOf(data) !== Kind.SNAPSHOT) {
      no('full');
      return this.tidy(peer, true);
    }
    if (kindOf(data) === Kind.LOG) this.log(peer, seat, data);
    else if (kindOf(data) === Kind.BLOB) {
      const { id, part, of } = json(text(headerOf(data)));
      if (!isFileName(id) || !whole(of, 1, 64) || !whole(part, 0, of - 1)) return no('not-valid');
      this.write(seat, { blobs: [{ id, part, of, frame: data }] });
      peer.send(JSON.stringify({ stored: [idOf(data)], last: this.store.last() }));
      this.tidy(peer);
    } else if (kindOf(data) === Kind.SNAPSHOT) this.snapshot(peer, seat, data, no);
    else no('not-valid');
  }

  /** The first one to write something says how those who read are known, and the ones who waited for that come in. */
  private write(by: Place, change: RelayChange) {
    const first = this.store.readers() === null;
    this.store.write(first ? { ...change, readers: by.readers } : change);
    if (!first) return;
    this.line = this.line.then(async () => {
      for (const [peer, place] of [...this.peers]) if (place.role === 'stranger' && place.proof) await this.read(peer, place, place.proof).catch(() => {});
    });
  }
  private async read(peer: Peer, place: Place, proof: string) {
    const readers = this.store.readers();
    if (readers === null) {
      // There is nothing here yet. They hear of it when there is.
      if (/^[\w-]{86}$/.test(proof)) {
        place.proof = proof;
        this.seated(peer, this.seatOf(peer)!);
      }
      return void peer.send(JSON.stringify({ ready: 0 }));
    }
    if (await proven(await roomKey(readers), this.room, place.nonce, proof, 'read')) {
      if (this.peers.get(peer) === place && place.role === 'stranger') this.admit(peer, place, 'reader');
    } else peer.send(JSON.stringify({ no: 'other-key' }));
  }

  private async question(peer: Peer, seat: Place, data: string): Promise<void> {
    if (data === 'ping') return void peer.send('pong');
    if (data.length > 20_000) return;
    const { edit, read, readers, get, ask } = json(data);
    if (typeof edit === 'string') {
      if (seat.role === 'writer') return void peer.send(JSON.stringify({ editor: true }));
      if (!isKey(readers) || !(await proven(await this.key, this.room, seat.nonce, edit))) return void peer.send(JSON.stringify({ no: 'read-only' }));
      // They may write, but what they write could be read by nobody here.
      if ((this.store.readers() ?? readers) !== readers) return void peer.send(JSON.stringify({ no: 'other-key' }));
      if (this.peers.get(peer) !== seat) return;
      seat.readers = readers;
      this.admit(peer, seat, 'writer');
    } else if (typeof read === 'string') {
      if (seat.role === 'stranger') await this.read(peer, seat, read);
    } else if (seat.role === 'stranger') return;
    else if (typeof get === 'string') {
      if (!isFileName(get) || !this.store.holds(get) || seat.files.length >= 8) return void peer.send(JSON.stringify({ none: get.slice(0, 64) }));
      if (seat.files.push(get) === 1) this.hand(peer, seat).catch(() => {});
    } else if (Array.isArray(ask)) {
      const names = [...new Set(ask.slice(0, 200))].filter(isFileName);
      // Each name is a question to the disk.
      seat.left -= names.length / 20;
      peer.send(JSON.stringify({ lacks: names.filter((id) => !this.store.holds(id)) }));
    }
  }
  /** Sends the files that somebody asked for, no faster than their line takes them. */
  private async hand(peer: Peer, seat: Place) {
    for (; seat.files.length; seat.files.shift()) {
      const parts = this.store.blob(seat.files[0]);
      if (!parts) peer.send(JSON.stringify({ none: seat.files[0] }));
      let k = 0;
      for (const frame of parts ?? []) {
        // A short question with a long answer costs as much as the answer.
        seat.left -= frame.length / MB;
        if (this.peers.get(peer) !== seat || peer.send(numbered(3, k++, frame)) === false) return;
        const wait = peer.wait?.();
        if (wait) await wait;
      }
    }
  }

  private log(peer: Peer, seat: Place, frame: Uint8Array) {
    const id = idOf(frame);
    // It came twice. Which number it got the first time is not known here.
    if (this.store.has(id)) return void peer.send(JSON.stringify({ stored: [id] }));
    const n = this.store.last() + 1;
    this.write(seat, { add: [{ n, frame }] });
    peer.send(JSON.stringify({ stored: [id], last: n }));
    const data = numbered(1, n, frame);
    for (const [p, place] of [...this.peers]) {
      // Someone who is behind gets it in its turn.
      if (place.role === 'stranger' || place.behind) continue;
      if (p !== peer && p.wait?.()) this.feed(p, place).catch(() => {});
      else if (p === peer || p.send(data) !== false) place.sent = n;
    }
    this.tidy(peer);
  }
  /**
   * Asks for a snapshot when the log is long, and when files that may no longer be used fill the room. `pressed` says that
   * something was just turned away for want of room.
   */
  private tidy(peer: Peer, pressed = false) {
    const n = this.store.last();
    if (!n) return;
    const { room, tidyAfter } = this.max;
    const size = this.store.size();
    // By number and not by a count in memory, because a Durable Object forgets what is in memory while it sleeps.
    const long = n - Math.max(this.store.tidied(), this.asked) >= tidyAfter;
    const crowded = size > room * 0.7 && size - this.lightest > room * 0.05 && n > this.asked;
    if (!long && !crowded && !(pressed && Date.now() - this.pressed.at > SNAPSHOT_TIME / 2)) return;
    if (pressed) this.pressed = { n, at: Date.now() };
    this.asked = n;
    if (crowded) this.lightest = size;
    peer.send(JSON.stringify({ tidy: n }));
  }

  private snapshot(peer: Peer, seat: Place, data: Uint8Array, no: (why: Refusal) => void) {
    const { upTo, part, of, id, drop } = json(text(headerOf(data)));
    // An older snapshot sent again would bring back old files and take out new ones. The parts take the last numbers of
    // what they stand for, so there are never more parts than numbers.
    const tidied = this.store.tidied();
    const from = tidied && this.pressed.n === tidied ? tidied : tidied + 1;
    if (!whole(upTo, from, this.store.last()) || !whole(of, 1, Math.min(30, upTo)) || !whole(part, 0, of - 1)) return no('not-valid');
    const name = JSON.stringify([upTo, of, id]);
    if (this.parts?.of !== name || this.parts.from !== peer) {
      // One at a time. One whose rest is not coming makes way.
      if (this.parts && this.parts.from !== peer && Date.now() - this.parts.at < SNAPSHOT_TIME) return no('not-stored');
      this.parts = { of: name, from: peer, at: Date.now(), have: new Map() };
    }
    const { have } = this.parts;
    have.set(part, data);
    if (have.size < of) return;
    this.parts = null;
    const add = [...have].sort((a, b) => a[0] - b[0]).map(([k, frame]) => ({ n: upTo - of + 1 + k, frame }));
    this.write(seat, { dropUpTo: upTo, add, dropBlobs: Array.isArray(drop) ? drop.filter(isFileName) : [] });
    this.pressed.n = 0;
    this.lightest = this.store.size();
    peer.send(JSON.stringify({ stored: add.map((a) => idOf(a.frame)), last: this.store.last() }));
  }

  /** What is not kept goes to those whose line is free, for the next one says the same or more. */
  private whisper(peer: Peer, data: Uint8Array) {
    for (const [p, place] of [...this.peers]) if (p !== peer && place.role !== 'stranger' && !p.wait?.()) p.send(data);
  }
}

/** For tests, and to show what a store has to do. */
export function memoryRelayStore(epoch = Math.random().toString(36).slice(2)): RelayStore {
  let log: { n: number; frame: Uint8Array }[] = [];
  let last = 0;
  let tidied = 0;
  let readers: string | null = null;
  const files = new Map<string, Uint8Array[]>();
  const store: RelayStore = {
    epoch: () => epoch,
    readers: () => readers,
    frames: (after) => log.filter((f) => f.n > after),
    last: () => last,
    has: (id) => log.some((f) => idOf(f.frame) === id),
    tidied: () => tidied,
    size: () => log.reduce((n, f) => n + f.frame.length, 0) + [...files.values()].flat().reduce((n, f) => n + (f?.length ?? 0), 0),
    write({ add = [], dropUpTo = 0, blobs = [], dropBlobs = [], readers: key }) {
      readers ??= key ?? null;
      log = [...log.filter((f) => f.n > dropUpTo), ...add].sort((a, b) => a.n - b.n);
      tidied = Math.max(tidied, dropUpTo);
      last = Math.max(last, ...add.map((a) => a.n));
      for (const id of dropBlobs) files.delete(id);
      for (const b of blobs) {
        const parts = files.get(b.id)?.length === b.of ? files.get(b.id)! : new Array<Uint8Array>(b.of);
        parts[b.part] = b.frame;
        files.set(b.id, parts);
      }
    },
    blob(id) {
      const parts = files.get(id);
      return parts && Array.from(parts).every(Boolean) ? parts : null;
    },
    holds: (id) => !!store.blob(id),
  };
  return store;
}
