import type { IncomingMessage } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isIPv6 } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { CLOSE, idOf, isRoom, Relay, type Peer, type Refusal, type RelayChange, type RelayStore } from '../../shared/relay.js';
import type { Config } from './config.js';
import { Limiter, newId, trusted } from './security.js';

/**
 * The relay for projects that are shared between browsers. It passes on frames that it can't read, and has nothing to do
 * with the accounts and projects of this server: it reads no cookie, and what it keeps is in a file of its own. Whoever
 * has the keys of a room may use the room, from any web page.
 */

const MONTH = 30 * 86400_000;
const MB = 1024 * 1024;
/**
 * What may wait in memory for people on slow lines: for one of them, for all from one address, and for everybody. The rest
 * stays on the disk until their line has taken what is on its way. Everybody may have one frame on its way in any case.
 */
const SLOW = { one: 4 * MB, address: 32 * MB, all: 200 * MB };
/** Whose line takes nothing for so long is gone, whatever else it says. */
const STALLED = 60_000;
/** A room takes 30, and a whole class can come from one address. */
const PER_ADDRESS = 64;

class RelayError extends Error {
  constructor(readonly refusal: Refusal) {
    super(refusal);
  }
}

/** One person can have countless addresses of the long kind, so those count by the half that belongs to their line. */
function lineOf(address: string): string {
  const a = address.replace(/^::ffff:(?=\d+\.)/i, '').replace(/%.*$/, '');
  if (!isIPv6(a)) return a;
  const [head, tail] = a.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const all = a.includes('::') ? [...left, ...new Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${all
    .slice(0, 4)
    .map((p) => p.replace(/^0+(?=.)/, ''))
    .join(':')}::/64`;
}
/** The address someone comes from. A proxy that the server trusts says it, as for the web server (see `trusted`). */
export function addressOf(req: IncomingMessage, proxies: (address: string) => boolean): string {
  const chain = [
    req.socket.remoteAddress ?? '',
    ...String(req.headers['x-forwarded-for'] ?? '')
      .split(',')
      .reverse(),
  ]
    .map((a) => a.trim())
    .filter(Boolean);
  return lineOf(chain.find((a) => !proxies(a)) ?? chain.at(-1) ?? '');
}

interface Row {
  epoch: string;
  last: number;
  tidied: number;
  readers: string | null;
}
/** Everything the rooms keep, in one database. */
export class RelayDb {
  private db: DatabaseSync;
  private total: number;

  constructor(
    file: string,
    private max: number,
  ) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA auto_vacuum = INCREMENTAL; PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS rooms (room TEXT PRIMARY KEY, epoch TEXT NOT NULL, last INTEGER NOT NULL, tidied INTEGER NOT NULL, readers TEXT, seen_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS frames (room TEXT NOT NULL, n INTEGER NOT NULL, id TEXT NOT NULL, frame BLOB NOT NULL, PRIMARY KEY (room, n));
      CREATE INDEX IF NOT EXISTS frames_by_id ON frames (room, id);
      CREATE TABLE IF NOT EXISTS files (room TEXT NOT NULL, id TEXT NOT NULL, part INTEGER NOT NULL, parts INTEGER NOT NULL, frame BLOB NOT NULL, PRIMARY KEY (room, id, part));`);
    this.total = this.sum('', []);
    this.sweep();
  }

  private sum(where: string, args: string[]): number {
    const of = (table: string) => (this.db.prepare(`SELECT COALESCE(SUM(LENGTH(frame)), 0) AS n FROM ${table} ${where}`).get(...args) as { n: number }).n;
    return of('frames') + of('files');
  }

  seen(room: string) {
    this.db.prepare('UPDATE rooms SET seen_at = ? WHERE room = ?').run(Date.now(), room);
  }

  /** Lets go of rooms that nobody has opened for a month. */
  sweep(before = Date.now() - MONTH) {
    for (const { room } of this.db.prepare('SELECT room FROM rooms WHERE seen_at < ?').all(before) as { room: string }[]) {
      this.total -= this.sum('WHERE room = ?', [room]);
      for (const table of ['frames', 'files', 'rooms']) this.db.prepare(`DELETE FROM ${table} WHERE room = ?`).run(room);
    }
    this.db.exec('PRAGMA incremental_vacuum');
  }

  close() {
    this.db.close();
  }

  /** The part of one room. It is written down when somebody who may write puts something into it. `mayMake` can refuse that. */
  room(room: string, mayMake: () => void): RelayStore {
    const { db } = this;
    let row = db.prepare('SELECT epoch, last, tidied, readers FROM rooms WHERE room = ?').get(room) as Row | undefined;
    let made = !!row;
    const at = row ?? (row = { epoch: newId(), last: 0, tidied: 0, readers: null });
    let size = made ? this.sum('WHERE room = ?', [room]) : 0;
    const frames = db.prepare('SELECT n, frame FROM frames WHERE room = ? AND n > ? ORDER BY n LIMIT 1');
    const has = db.prepare('SELECT 1 FROM frames WHERE room = ? AND id = ?');
    const file = db.prepare('SELECT frame FROM files WHERE room = ? AND id = ? AND part = ?');
    const count = db.prepare('SELECT COUNT(*) AS n, MAX(parts) AS parts FROM files WHERE room = ? AND id = ?');
    const apply = ({ add = [], dropUpTo = 0, blobs = [], dropBlobs = [], readers = at.readers ?? undefined }: RelayChange) => {
      if (!made) mayMake();
      const more = [...add, ...blobs].reduce((n, f) => n + f.frame.length, 0);
      if (!dropUpTo && this.total + more > this.max) throw new RelayError('not-stored');
      let change = more;
      const lose = (table: string, where: string, ...args: (string | number)[]) => {
        change -= (db.prepare(`SELECT COALESCE(SUM(LENGTH(frame)), 0) AS n FROM ${table} WHERE room = ? AND ${where}`).get(room, ...args) as { n: number }).n;
        db.prepare(`DELETE FROM ${table} WHERE room = ? AND ${where}`).run(room, ...args);
      };
      const last = Math.max(at.last, ...add.map((a) => a.n));
      const tidied = Math.max(at.tidied, dropUpTo);
      db.exec('BEGIN');
      try {
        db.prepare(
          'INSERT INTO rooms (room, epoch, last, tidied, readers, seen_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET last = excluded.last, tidied = excluded.tidied, readers = excluded.readers, seen_at = excluded.seen_at',
        ).run(room, at.epoch, last, tidied, readers ?? null, Date.now());
        if (dropUpTo) lose('frames', 'n <= ?', dropUpTo);
        for (const { n, frame } of add) db.prepare('INSERT INTO frames (room, n, id, frame) VALUES (?, ?, ?, ?)').run(room, n, idOf(frame), frame);
        for (const id of dropBlobs) lose('files', 'id = ?', id);
        for (const b of blobs) {
          lose('files', 'id = ? AND (part = ? OR parts != ?)', b.id, b.part, b.of);
          db.prepare('INSERT INTO files (room, id, part, parts, frame) VALUES (?, ?, ?, ?, ?)').run(room, b.id, b.part, b.of, b.frame);
        }
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      made = true;
      Object.assign(at, { last, tidied, readers: readers ?? null });
      size += change;
      this.total += change;
    };
    const store: RelayStore = {
      epoch: () => at.epoch,
      last: () => at.last,
      tidied: () => at.tidied,
      size: () => size,
      readers: () => at.readers,
      has: (id) => !!has.get(room, id),
      // One at a time from the disk, because whoever gets them may take their time.
      *frames(after) {
        for (let f; (f = frames.get(room, after) as { n: number; frame: Uint8Array } | undefined); after = f.n) yield f;
      },
      holds(id) {
        const { n, parts: of } = count.get(room, id) as { n: number; parts: number | null };
        return n > 0 && n === of;
      },
      blob: (id) =>
        store.holds(id)
          ? (function* () {
              for (let k = 0, p; (p = file.get(room, id, k) as { frame: Uint8Array } | undefined); k++) yield p.frame;
            })()
          : null,
      write: apply,
    };
    return store;
  }
}

/** What is on its way to one connection. */
interface Line {
  ws: WebSocket;
  waits: number;
  /** When their line last took something, or since when something waits. */
  moved: number;
  /** Those who go on when there is room again. */
  idle: (() => void)[];
}

export class RelayServer {
  private wss = new WebSocketServer({ noServer: true, maxPayload: 1_200_000, perMessageDeflate: false });
  private rooms = new Map<string, Relay>();
  /** Every connection by where it comes from, with how much waits for all of them. */
  private here = new Map<string, { lines: Set<Line>; waits: number }>();
  private waits = 0;
  private newRooms = new Limiter(10, 60 * 60_000);
  private visits = new Limiter(600, 60_000);
  private timers: NodeJS.Timeout[];
  private proxies: (address: string) => boolean;
  readonly db: RelayDb;

  constructor(config: Pick<Config, 'dataDir' | 'relayMax' | 'trustProxy'>) {
    this.db = new RelayDb(path.join(config.dataDir, 'relay.db'), config.relayMax);
    this.proxies = trusted(config.trustProxy);
    const alive = new WeakMap<WebSocket, boolean>();
    this.wss.on('connection', (ws) => {
      alive.set(ws, true);
      ws.on('pong', () => alive.set(ws, true));
    });
    this.timers = [
      setInterval(() => {
        for (const ws of this.wss.clients) {
          if (alive.get(ws) === false) ws.terminate();
          else (alive.set(ws, false), ws.ping());
        }
      }, 30_000),
      // An answer to a ping only says that somebody is there, and not that they take what they asked for.
      setInterval(() => this.endStalled(), 5000),
      setInterval(() => {
        for (const room of this.rooms.keys()) this.db.seen(room);
        this.db.sweep();
      }, 60 * 60_000),
    ];
    for (const t of this.timers) t.unref();
  }

  endStalled(before = Date.now() - STALLED) {
    for (const { lines } of this.here.values()) for (const l of lines) if (l.waits && l.moved < before) l.ws.terminate();
  }
  /** How much waits in memory. */
  get waiting() {
    return this.waits;
  }
  private count(line: Line, from: string, n: number) {
    line.waits += n;
    this.waits += n;
    this.here.get(from)!.waits += n;
  }

  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const room = /^\/relay\/v1\/([^/]+)$/.exec(url.pathname)?.[1] ?? '';
    const refuse = (status: string) => {
      socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    };
    if (!isRoom(room)) return refuse('404 Not Found');
    const from = addressOf(req, this.proxies);
    try {
      this.visits.hit(from);
    } catch {
      return refuse('429 Too Many Requests');
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', () => ws.terminate());
      const { lines } = this.here.get(from) ?? { lines: new Set<Line>() };
      if (lines.size >= PER_ADDRESS) return ws.close(CLOSE.busy, 'Too many connections');
      const line: Line = { ws, waits: 0, moved: Date.now(), idle: [] };
      if (!lines.size) this.here.set(from, { lines, waits: 0 });
      lines.add(line);
      ws.on('close', () => {
        this.count(line, from, -line.waits);
        lines.delete(line);
        if (!lines.size) this.here.delete(from);
        for (const go of line.idle.splice(0)) go();
        this.goOn(from);
      });
      this.wss.emit('connection', ws, req);
      this.enter(line, room, from, Number(url.searchParams.get('from')), url.searchParams.get('epoch'));
    });
  }

  /** Whether the disk has to wait for this line. */
  private held = (line: Line, from: string) => line.waits > 0 && (line.waits > SLOW.one || this.here.get(from)!.waits > SLOW.address || this.waits > SLOW.all);
  private goOn(from: string) {
    for (const l of this.here.get(from)?.lines ?? []) if (l.idle.length && !this.held(l, from)) for (const go of l.idle.splice(0)) go();
  }

  private enter(line: Line, room: string, address: string, after: number, epoch: string | null) {
    const { ws } = line;
    let relay = this.rooms.get(room);
    if (!relay) {
      const store = this.db.room(room, () => {
        try {
          this.newRooms.hit(address);
        } catch {
          throw new RelayError('too-many-rooms');
        }
      });
      this.rooms.set(room, (relay = new Relay(room, store)));
      relay.why = (e) => (e instanceof RelayError ? e.refusal : (console.error('[relay]', (e as Error).message), 'not-stored'));
    }
    const here = relay;
    const peer: Peer = {
      send: (data) => {
        if (ws.readyState !== ws.OPEN) return false;
        const n = data.length;
        if (!line.waits) line.moved = Date.now();
        this.count(line, address, n);
        ws.send(data, { binary: typeof data !== 'string' }, () => {
          // Once it is closed, everything was counted off.
          if (!line.waits) return;
          this.count(line, address, -n);
          line.moved = Date.now();
          this.goOn(address);
        });
        return true;
      },
      wait: () => (this.held(line, address) && ws.readyState === ws.OPEN ? new Promise<void>((go) => line.idle.push(go)) : null),
      close: (code, why) => ws.close(code, why),
    };
    ws.on('close', () => {
      here.leave(peer);
      // Their last words may still be under way. A second relay for the same room would give a number to a change that this
      // one has just given away, and nothing could be stored there any more.
      void here.quiet().then(() => {
        if (!here.people && this.rooms.get(room) === here) this.rooms.delete(room);
      });
    });
    let heard = 0;
    let seen = false;
    ws.on('message', (data: Buffer, binary) => {
      // What comes faster than it can be checked waits with the sender.
      if (++heard > 30) ws.pause();
      void here.hear(peer, binary ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : data.toString('utf8')).finally(() => {
        // A visit by somebody without a link doesn't make a room last longer.
        if (!seen && (here.seatOf(peer)?.role ?? 'stranger') !== 'stranger') (this.db.seen(room), (seen = true));
        if (--heard < 10 && ws.isPaused) ws.resume();
      });
    });
    here.join(peer, after, epoch, newId(18));
  }

  close() {
    for (const t of this.timers) clearInterval(t);
    for (const ws of this.wss.clients) ws.terminate();
    this.wss.close();
    this.db.close();
  }
}
