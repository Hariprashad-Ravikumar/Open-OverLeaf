/**
 * A relay that passes on sealed frames and keeps the ones it is told to keep. It can't open them. The same class runs
 * behind a WebSocket of the Open-OverLeaf server and in a Cloudflare Durable Object.
 *
 * Client to relay: a frame of room.ts as it is, or a line of JSON:
 *   {"edit":"<proof>"}              shows that this client may write (see `prove`). Without it no frame is kept
 *   {"get":"<file>"}                asks for a file
 *   {"ask":["<file>"]}              asks which of these files the relay lacks
 *   ping                            the relay says pong
 * Relay to client: JSON lines, or [type (1)] [number (4, big endian)] [frame]:
 *   {"hello":{"last":n,"people":n,"epoch":"<id>","nonce":"<id>"}} first, always. A new epoch means that the relay starts from nothing
 *   type 1  a kept frame and its number, in order
 *   type 2  a frame that is not kept
 *   type 3  a part of a file someone asked for
 *   {"ready":n}                     everything up to n was sent
 *   {"editor":true}                 the proof was right
 *   {"stored":["<id>"],"last":n}    frames of this client that are on disk now, by the first 8 bytes of their signature
 *   {"tidy":n}                      asks this client for a snapshot of everything up to n
 *   {"none":"<file>"}, {"lacks":["<file>"]}
 *   {"no":"<why>","id":"<id>"}      a frame was not taken. Why is one of `Refusal`
 */
import { b64, headerOf, Kind, kindOf, proven, roomKey, signed } from './room.js';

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
  /** Everything in one step, or nothing. */
  write(change: RelayChange): void;
  blob(id: string): Uint8Array[] | null;
  /** Whether `blob` would find all of it. */
  holds(id: string): boolean;
}
export interface RelayChange {
  add?: { n: number; frame: Uint8Array }[];
  dropUpTo?: number;
  blobs?: { id: string; part: number; of: number; frame: Uint8Array }[];
  dropBlobs?: string[];
}
export interface Peer {
  /** False when nobody is there to hear it any more. */
  send(data: string | Uint8Array): boolean | void;
  close(code: number, why: string): void;
}
export type Refusal = 'large' | 'read-only' | 'full' | 'not-valid' | 'not-stored' | 'spent' | 'too-many-rooms';
/** What a relay closes a connection with. */
export const CLOSE = { flood: 4429, people: 4430, busy: 4431, spent: 4432 } as const;
export const LIMITS = { frame: 1_100_000, live: 32_000, room: 100 * 1024 * 1024, people: 30, tidyAfter: 400, perSecond: 40 };
const MB = 1024 * 1024;

export const isRoom = (s: string) => /^[\w-]{42}[AEIMQUYcgkosw048]$/.test(s);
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

interface Seat {
  left: number;
  at: number;
  nonce: string;
  writer: boolean;
}

export class Relay {
  private peers = new Map<Peer, Seat>();
  private key: Promise<CryptoKey>;
  private line: Promise<unknown> = Promise.resolve();
  /** The parts of a snapshot that is on its way. */
  private parts: { of: string; have: Map<number, Uint8Array> } | null = null;
  private asked = 0;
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

  get people() {
    return this.peers.size;
  }

  private get max() {
    return this.limits as typeof LIMITS;
  }

  /** Lets someone in and sends what came after the number they have. The nonce is what their proof has to be about. */
  join(peer: Peer, after: number, epoch: string | null, nonce: string): boolean {
    if (this.peers.size >= this.max.people) {
      peer.close(CLOSE.people, 'This project has as many people in it as it takes');
      return false;
    }
    this.adopt(peer, nonce, false);
    const last = this.store.last();
    // A number from before the relay lost its data says nothing. The parts of a snapshot are only of use together, so
    // whoever is behind it gets all of them.
    const from = epoch !== this.store.epoch() || !whole(after, 0, last) || after < this.store.tidied() ? 0 : after;
    peer.send(JSON.stringify({ hello: { last, people: this.peers.size, epoch: this.store.epoch(), nonce } }));
    for (const { n, frame } of this.store.frames(from)) if (peer.send(numbered(1, n, frame)) === false) return false;
    peer.send(JSON.stringify({ ready: last }));
    return true;
  }

  /** The same without a greeting, for a relay that slept while its connections stayed open. */
  adopt(peer: Peer, nonce: string, writer: boolean) {
    this.peers.set(peer, { left: this.max.perSecond * 5, at: Date.now(), nonce, writer });
  }
  isWriter = (peer: Peer) => !!this.peers.get(peer)?.writer;

  leave(peer: Peer) {
    this.peers.delete(peer);
  }

  /** One at a time, so that the numbers and what others see have the same order. */
  hear(peer: Peer, data: string | Uint8Array): Promise<void> {
    const next = this.line
      .then(() => this.take(peer, data))
      .catch((e) => void peer.send(JSON.stringify({ no: this.why(e), ...(typeof data !== 'string' && { id: idOf(data) }) })));
    this.line = next;
    return next;
  }

  private async take(peer: Peer, data: string | Uint8Array): Promise<void> {
    const seat = this.peers.get(peer);
    if (!seat) return;
    const now = Date.now();
    seat.left = Math.min(this.max.perSecond * 5, seat.left + ((now - seat.at) / 1000) * this.max.perSecond) - 1;
    seat.at = now;
    if (seat.left < 0) {
      this.leave(peer);
      return peer.close(CLOSE.flood, 'Too much at once');
    }
    if (typeof data === 'string') return this.question(peer, seat, data);
    const no = (why: Refusal) => void peer.send(JSON.stringify({ no: why, id: idOf(data) }));
    if (data.length < 31 || data.length > this.max.frame) return no('large');
    if (kindOf(data) === Kind.LIVE) return data.length > this.max.live ? undefined : this.others(peer, numbered(2, 0, data));
    // The proof keeps someone who may only read from filling the room with frames that others signed long ago.
    if (!seat.writer || !(await signed(await this.key, data))) return no('read-only');
    if (this.store.size() + data.length > this.max.room && kindOf(data) !== Kind.SNAPSHOT) return no('full');
    if (kindOf(data) === Kind.LOG) this.log(peer, data);
    else if (kindOf(data) === Kind.BLOB) {
      const { id, part, of } = json(text(headerOf(data)));
      if (!isFileName(id) || !whole(of, 1, 64) || !whole(part, 0, of - 1)) return no('not-valid');
      this.store.write({ blobs: [{ id, part, of, frame: data }] });
      peer.send(JSON.stringify({ stored: [idOf(data)], last: this.store.last() }));
    } else if (kindOf(data) === Kind.SNAPSHOT) this.snapshot(peer, data, no);
    else no('not-valid');
  }

  private async question(peer: Peer, seat: Seat, data: string): Promise<void> {
    if (data === 'ping') return void peer.send('pong');
    if (data.length > 20_000) return;
    const { edit, get, ask } = json(data);
    if (typeof edit === 'string') {
      seat.writer ||= await proven(await this.key, this.room, seat.nonce, edit);
      peer.send(JSON.stringify(seat.writer ? { editor: true } : { no: 'read-only' }));
    } else if (typeof get === 'string') {
      const parts = isFileName(get) ? this.store.blob(get) : null;
      if (!parts) return void peer.send(JSON.stringify({ none: get.slice(0, 64) }));
      // A short question with a long answer costs as much as the answer.
      seat.left -= parts.reduce((n, p) => n + p.length, 0) / MB;
      for (const [k, frame] of parts.entries()) if (peer.send(numbered(3, k, frame)) === false) return;
    } else if (Array.isArray(ask)) {
      const lacks = ask.slice(0, 200).filter((id) => isFileName(id) && !this.store.holds(id));
      peer.send(JSON.stringify({ lacks }));
    }
  }

  private log(peer: Peer, frame: Uint8Array) {
    const id = idOf(frame);
    const last = this.store.last();
    if (this.store.has(id)) return void peer.send(JSON.stringify({ stored: [id], last }));
    const n = last + 1;
    this.store.write({ add: [{ n, frame }] });
    peer.send(JSON.stringify({ stored: [id], last: n }));
    this.others(peer, numbered(1, n, frame));
    // By number and not by a count in memory, because a Durable Object forgets what is in memory while it sleeps.
    if (n - Math.max(this.store.tidied(), this.asked) >= this.max.tidyAfter) {
      this.asked = n;
      peer.send(JSON.stringify({ tidy: n }));
    }
  }

  private snapshot(peer: Peer, data: Uint8Array, no: (why: Refusal) => void) {
    const { upTo, part, of, id, drop } = json(text(headerOf(data)));
    // An older snapshot sent again would bring back old files and take out new ones. The parts take the last numbers of
    // what they stand for, so there are never more parts than numbers.
    if (!whole(upTo, this.store.tidied() + 1, this.store.last()) || !whole(of, 1, Math.min(30, upTo)) || !whole(part, 0, of - 1)) return no('not-valid');
    const name = JSON.stringify([upTo, of, id]);
    // A snapshot that has begun later takes the place of one that is not coming.
    if (this.parts?.of !== name) this.parts = { of: name, have: new Map() };
    const { have } = this.parts;
    have.set(part, data);
    if (have.size < of) return;
    this.parts = null;
    const add = [...have].sort((a, b) => a[0] - b[0]).map(([k, frame]) => ({ n: upTo - of + 1 + k, frame }));
    this.store.write({ dropUpTo: upTo, add, dropBlobs: Array.isArray(drop) ? drop.filter(isFileName) : [] });
    peer.send(JSON.stringify({ stored: add.map((a) => idOf(a.frame)), last: this.store.last() }));
  }

  private others(peer: Peer, data: Uint8Array) {
    for (const p of [...this.peers.keys()]) if (p !== peer) p.send(data);
  }
}

/** For tests, and to show what a store has to do. */
export function memoryRelayStore(epoch = Math.random().toString(36).slice(2)): RelayStore {
  let log: { n: number; frame: Uint8Array }[] = [];
  let last = 0;
  let tidied = 0;
  const files = new Map<string, Uint8Array[]>();
  const store: RelayStore = {
    epoch: () => epoch,
    frames: (after) => log.filter((f) => f.n > after),
    last: () => last,
    has: (id) => log.some((f) => idOf(f.frame) === id),
    tidied: () => tidied,
    size: () => log.reduce((n, f) => n + f.frame.length, 0) + [...files.values()].flat().reduce((n, f) => n + (f?.length ?? 0), 0),
    write({ add = [], dropUpTo = 0, blobs = [], dropBlobs = [] }) {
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
