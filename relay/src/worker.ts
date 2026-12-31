/**
 * The relay of Open-OverLeaf on Cloudflare: one Durable Object for each shared project, which sleeps while nobody types.
 * What it passes on and keeps is sealed in the browsers. The rules are in shared/relay.ts, the same as behind a server.
 */
import { DurableObject } from 'cloudflare:workers';
import { CLOSE, idOf, isRoom, Relay, type Peer, type RelayStore, type Seat } from '../../shared/relay.js';

interface Env {
  ROOMS: DurableObjectNamespace<Room>;
}
const MONTH = 30 * 86400_000;
/** An object has 128 MB of memory, and what goes to someone who just came in has to fit in it. */
const ROOM_SIZE = 60 * 1024 * 1024;
const SPENT = /exceeded|free tier|limit/i;
const random = () => crypto.randomUUID().replace(/-/g, '');

/** A browser can't see why a connection was refused. So it is taken, and closed with the reason. */
function closed(code: number, why: string): Response {
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  server.close(code, why);
  return new Response(null, { status: 101, webSocket: client });
}

export default {
  async fetch(request, env) {
    const room = /^\/relay\/v1\/([^/]+)$/.exec(new URL(request.url).pathname)?.[1] ?? '';
    if (!isRoom(room)) return new Response('There is nothing here.\n', { status: 404 });
    if (request.headers.get('Upgrade') !== 'websocket')
      return new Response('This is a relay for shared projects. It answers over a WebSocket.\n', { status: 426 });
    try {
      return await env.ROOMS.get(env.ROOMS.idFromName(room)).fetch(request);
    } catch (e) {
      return SPENT.test((e as Error).message) ? closed(CLOSE.spent, 'Used up for today') : closed(CLOSE.busy, 'Try again later');
    }
  },
} satisfies ExportedHandler<Env>;

function storeOf(storage: DurableObjectStorage): RelayStore {
  const { sql } = storage;
  // The tables come with the first thing to keep, so that a room nobody wrote into costs nothing.
  const there = () => sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'room'").toArray().length > 0;
  let made = there();
  const row = made
    ? sql.exec<{ epoch: string; tidied: number; readers: string | null }>('SELECT epoch, tidied, readers FROM room').one()
    : { epoch: random(), tidied: 0, readers: null };
  let last = made ? sql.exec<{ n: number }>('SELECT COALESCE(MAX(n), 0) AS n FROM frames').one().n : 0;
  // The size of the database doesn't get smaller when something is deleted.
  const sum = (table: string, where: string, ...args: (string | number)[]) =>
    sql.exec<{ n: number }>(`SELECT COALESCE(SUM(LENGTH(frame)), 0) AS n FROM ${table} WHERE ${where}`, ...args).one().n;
  let size = made ? sum('frames', '1') + sum('files', '1') : 0;
  const bytes = (b: ArrayBuffer) => new Uint8Array(b);
  const store: RelayStore = {
    epoch: () => row.epoch,
    last: () => last,
    tidied: () => row.tidied,
    readers: () => row.readers,
    size: () => size,
    // Rows that are read count too, so only the newest are looked at. An older frame changes nothing when it comes twice.
    has: (id) =>
      made &&
      sql
        .exec<{ id: string }>('SELECT id FROM frames ORDER BY n DESC LIMIT 20')
        .toArray()
        .some((f) => f.id === id),
    *frames(after) {
      if (!made) return;
      // One at a time, because all of them may be more than the object may hold in memory.
      for (let n = after; ;) {
        const f = sql.exec<{ n: number; frame: ArrayBuffer }>('SELECT n, frame FROM frames WHERE n > ? ORDER BY n LIMIT 1', n).toArray()[0];
        if (!f) return;
        yield { n: (n = f.n), frame: bytes(f.frame) };
      }
    },
    holds(id) {
      if (!made) return false;
      const { n, parts } = sql.exec<{ n: number; parts: number | null }>('SELECT COUNT(*) AS n, MAX(parts) AS parts FROM files WHERE id = ?', id).one();
      return n > 0 && n === parts;
    },
    blob: (id) =>
      store.holds(id)
        ? (function* () {
            for (let k = 0; ; k++) {
              const f = sql.exec<{ frame: ArrayBuffer }>('SELECT frame FROM files WHERE id = ? AND part = ?', id, k).toArray()[0];
              if (!f) return;
              yield bytes(f.frame);
            }
          })()
        : null,
    write({ add = [], dropUpTo = 0, blobs = [], dropBlobs = [], readers }) {
      if (!made) {
        sql.exec(`CREATE TABLE room (epoch TEXT NOT NULL, tidied INTEGER NOT NULL, readers TEXT);
          CREATE TABLE frames (n INTEGER PRIMARY KEY, id TEXT NOT NULL, frame BLOB NOT NULL);
          CREATE TABLE files (id TEXT NOT NULL, part INTEGER NOT NULL, parts INTEGER NOT NULL, frame BLOB NOT NULL, PRIMARY KEY (id, part)) WITHOUT ROWID;`);
        sql.exec('INSERT INTO room (epoch, tidied) VALUES (?, 0)', row.epoch);
      }
      if (readers) sql.exec('UPDATE room SET readers = ?', readers);
      if (dropUpTo) {
        sql.exec('DELETE FROM frames WHERE n <= ?', dropUpTo);
        sql.exec('UPDATE room SET tidied = MAX(tidied, ?)', dropUpTo);
      }
      for (const { n, frame } of add) sql.exec('INSERT INTO frames (n, id, frame) VALUES (?, ?, ?)', n, idOf(frame), frame);
      for (const id of dropBlobs) sql.exec('DELETE FROM files WHERE id = ?', id);
      for (const b of blobs) {
        sql.exec('DELETE FROM files WHERE id = ? AND (part = ? OR parts != ?)', b.id, b.part, b.of);
        sql.exec('INSERT INTO files (id, part, parts, frame) VALUES (?, ?, ?, ?)', b.id, b.part, b.of, b.frame);
      }
    },
  };
  return {
    ...store,
    write(change) {
      const { add = [], blobs = [], dropBlobs = [], dropUpTo = 0 } = change;
      let now = size + [...add, ...blobs].reduce((n, f) => n + f.frame.length, 0);
      // Everything in it, or nothing.
      storage.transactionSync(() => {
        if (made) {
          if (dropUpTo) now -= sum('frames', 'n <= ?', dropUpTo);
          for (const id of dropBlobs) now -= sum('files', 'id = ?', id);
          for (const b of blobs) now -= sum('files', 'id = ? AND (part = ? OR parts != ?)', b.id, b.part, b.of);
        }
        store.write(change);
      });
      made = true;
      size = now;
      row.readers = change.readers ?? row.readers;
      last = Math.max(last, ...(change.add ?? []).map((a) => a.n));
      row.tidied = Math.max(row.tidied, change.dropUpTo ?? 0);
    },
  };
}

export class Room extends DurableObject<Env> {
  private relay: Relay | null = null;
  private peers = new Map<WebSocket, Peer>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  /** The relay, made again after a sleep from what is stored and who is still connected. */
  private open(room: string): Relay {
    if (this.relay) return this.relay;
    const relay = (this.relay = new Relay(room, storeOf(this.ctx.storage), { room: ROOM_SIZE }));
    relay.why = (e) => (SPENT.test((e as Error).message) ? 'spent' : 'not-stored');
    relay.seated = (peer, seat) => {
      for (const [ws, p] of this.peers) if (p === peer) ws.serializeAttachment(seat);
    };
    for (const ws of this.ctx.getWebSockets()) {
      const seat = ws.deserializeAttachment() as Seat | null;
      if (seat && ws.readyState === WebSocket.OPEN) relay.adopt(this.peer(ws), seat);
    }
    return relay;
  }

  private peer(ws: WebSocket): Peer {
    let peer = this.peers.get(ws);
    if (!peer) {
      peer = {
        send(data) {
          try {
            ws.send(data);
            return true;
          } catch {
            return false;
          }
        },
        close: (code, why) => ws.close(code, why),
      };
      this.peers.set(ws, peer);
    }
    return peer;
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const room = url.pathname.split('/').pop()!;
    const relay = this.open(room);
    await this.ctx.storage.setAlarm(Date.now() + MONTH);
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [room]);
    const nonce = random();
    const peer = this.peer(server);
    relay.join(peer, Number(url.searchParams.get('from')), url.searchParams.get('epoch'), nonce);
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer) {
    const relay = this.open(this.ctx.getTags(ws)[0]);
    const peer = this.peer(ws);
    await relay.hear(peer, typeof data === 'string' ? data : new Uint8Array(data));
  }

  override webSocketClose(ws: WebSocket) {
    this.left(ws);
  }
  override webSocketError(ws: WebSocket) {
    this.left(ws);
  }
  private left(ws: WebSocket) {
    const peer = this.peers.get(ws);
    if (peer) this.relay?.leave(peer);
    this.peers.delete(ws);
    try {
      ws.close();
    } catch {
      // It is closed already.
    }
  }

  /** Nobody came for a month. */
  override async alarm() {
    if (this.ctx.getWebSockets().length) return this.ctx.storage.setAlarm(Date.now() + MONTH);
    await this.ctx.storage.deleteAll();
    this.relay = null;
  }
}
