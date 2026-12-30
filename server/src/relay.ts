import type { IncomingMessage } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { CLOSE, idOf, isRoom, Relay, type Peer, type Refusal, type RelayChange, type RelayStore } from '../../shared/relay.js';
import type { Config } from './config.js';
import { Limiter, newId } from './security.js';

/**
 * The relay for projects that are shared between browsers. It passes on frames that it can't read, and has nothing to do
 * with the accounts and projects of this server: it reads no cookie, and what it keeps is in a file of its own. Whoever
 * has the keys of a room may use the room, from any web page.
 */

const MONTH = 30 * 86400_000;
/** What may wait in memory for people on slow lines: for one of them, and for all. */
const SLOW = 160 * 1024 * 1024;
const SLOW_ALL = 400 * 1024 * 1024;
const PER_ADDRESS = 20;

class RelayError extends Error {
  constructor(readonly refusal: Refusal) {
    super(refusal);
  }
}

/** The address someone comes from. A proxy on this machine says it, as in `trust proxy` of the web server. */
export function addressOf(req: IncomingMessage): string {
  const local = (a: string) => /^(::1|(::ffff:)?127\.[\d.]+)$/.test(a);
  const chain = [
    req.socket.remoteAddress ?? '',
    ...String(req.headers['x-forwarded-for'] ?? '')
      .split(',')
      .reverse(),
  ]
    .map((a) => a.trim())
    .filter(Boolean);
  return chain.find((a) => !local(a)) ?? chain.at(-1) ?? '';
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
      CREATE TABLE IF NOT EXISTS rooms (room TEXT PRIMARY KEY, epoch TEXT NOT NULL, last INTEGER NOT NULL, tidied INTEGER NOT NULL, seen_at INTEGER NOT NULL);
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
    let row = db.prepare('SELECT epoch, last, tidied FROM rooms WHERE room = ?').get(room) as { epoch: string; last: number; tidied: number } | undefined;
    let made = !!row;
    const at = row ?? (row = { epoch: newId(), last: 0, tidied: 0 });
    let size = made ? this.sum('WHERE room = ?', [room]) : 0;
    const frames = db.prepare('SELECT n, frame FROM frames WHERE room = ? AND n > ? ORDER BY n');
    const has = db.prepare('SELECT 1 FROM frames WHERE room = ? AND id = ?');
    const parts = db.prepare('SELECT parts, frame FROM files WHERE room = ? AND id = ? ORDER BY part');
    const count = db.prepare('SELECT COUNT(*) AS n, MAX(parts) AS parts FROM files WHERE room = ? AND id = ?');
    const apply = ({ add = [], dropUpTo = 0, blobs = [], dropBlobs = [] }: RelayChange) => {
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
          'INSERT INTO rooms (room, epoch, last, tidied, seen_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET last = excluded.last, tidied = excluded.tidied, seen_at = excluded.seen_at',
        ).run(room, at.epoch, last, tidied, Date.now());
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
      Object.assign(at, { last, tidied });
      size += change;
      this.total += change;
    };
    const store: RelayStore = {
      epoch: () => at.epoch,
      last: () => at.last,
      tidied: () => at.tidied,
      size: () => size,
      has: (id) => !!has.get(room, id),
      frames: (after) => frames.iterate(room, after) as unknown as Iterable<{ n: number; frame: Uint8Array }>,
      holds(id) {
        const { n, parts: of } = count.get(room, id) as { n: number; parts: number | null };
        return n > 0 && n === of;
      },
      blob: (id) => (store.holds(id) ? (parts.all(room, id) as { frame: Uint8Array }[]).map((p) => p.frame) : null),
      write: apply,
    };
    return store;
  }
}

export class RelayServer {
  private wss = new WebSocketServer({ noServer: true, maxPayload: 1_200_000, perMessageDeflate: false });
  private rooms = new Map<string, Relay>();
  private here = new Map<string, number>();
  private newRooms = new Limiter(10, 60 * 60_000);
  private visits = new Limiter(240, 60_000);
  private buffered = 0;
  private timers: NodeJS.Timeout[];
  readonly db: RelayDb;

  constructor(config: Pick<Config, 'dataDir' | 'relayMax'>) {
    this.db = new RelayDb(path.join(config.dataDir, 'relay.db'), config.relayMax);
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
      setInterval(() => {
        for (const room of this.rooms.keys()) this.db.seen(room);
        this.db.sweep();
      }, 60 * 60_000),
    ];
    for (const t of this.timers) t.unref();
  }

  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const room = /^\/relay\/v1\/([^/]+)$/.exec(url.pathname)?.[1] ?? '';
    const refuse = (status: string) => {
      socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    };
    if (!isRoom(room)) return refuse('404 Not Found');
    const from = addressOf(req);
    try {
      this.visits.hit(from);
    } catch {
      return refuse('429 Too Many Requests');
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', () => ws.terminate());
      if ((this.here.get(from) ?? 0) >= PER_ADDRESS || this.buffered > SLOW_ALL) return ws.close(CLOSE.busy, 'Too many connections');
      this.here.set(from, (this.here.get(from) ?? 0) + 1);
      this.wss.emit('connection', ws, req);
      this.enter(ws, room, from, Number(url.searchParams.get('from')), url.searchParams.get('epoch'));
      ws.on('close', () => {
        const n = this.here.get(from)! - 1;
        if (n) this.here.set(from, n);
        else this.here.delete(from);
      });
    });
  }

  private enter(ws: WebSocket, room: string, address: string, after: number, epoch: string | null) {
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
    this.db.seen(room);
    let waits = 0;
    const peer: Peer = {
      send: (data) => {
        if (ws.readyState !== ws.OPEN) return false;
        // Someone who asks for much and reads nothing must not fill the memory.
        if (waits > SLOW || this.buffered > SLOW_ALL * 1.5) return (ws.terminate(), false);
        const n = data.length;
        waits += n;
        this.buffered += n;
        ws.send(data, { binary: typeof data !== 'string' }, () => {
          waits -= n;
          this.buffered -= n;
        });
        return true;
      },
      close: (code, why) => ws.close(code, why),
    };
    ws.on('close', () => {
      here.leave(peer);
      if (here.people || this.rooms.get(room) !== here) return;
      this.rooms.delete(room);
    });
    let heard = 0;
    ws.on('message', (data: Buffer, binary) => {
      // What comes faster than it can be checked waits with the sender.
      if (++heard > 30) ws.pause();
      void here.hear(peer, binary ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : data.toString('utf8')).finally(() => {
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
