import http, { type IncomingMessage } from 'node:http';
import { Duplex, pipeline, type Readable } from 'node:stream';
import { WebSocket } from 'ws';
import { APP_COOKIE } from '../../shared/appkey.js';

/** One end of a channel between two processes of the app, as Electron makes them. */
export interface Port {
  on(event: 'message', fn: (e: { data: unknown }) => void): unknown;
  on(event: 'close', fn: () => void): unknown;
  postMessage(message: unknown): void;
  start(): void;
  close(): void;
}

/** As for a socket whose other end is gone. */
const closed = () => Object.assign(new Error('The other end is gone'), { code: 'ECONNRESET' });

/**
 * A connection to the server that has no address. It goes from one process of the app to the other, so no other program can
 * answer it, read it or take its place, also while the server is down. The server's HTTP and websockets run over it unchanged.
 */
export class Line extends Duplex {
  /** For the server, whoever comes this way sits at this computer. */
  readonly remoteAddress = '127.0.0.1';
  private written: ((e?: Error | null) => void) | null = null;
  private owed = false;
  private ended = false;
  private gone = false;

  constructor(private port: Port) {
    super();
    port.on('message', ({ data }) => {
      if (data === 'next') {
        const done = this.written;
        this.written = null;
        done?.();
      } else if (data === 'end') this.finish();
      else if (data instanceof Uint8Array && !this.ended) {
        if (this.push(Buffer.from(data.buffer, data.byteOffset, data.byteLength))) port.postMessage('next');
        else this.owed = true;
      }
    });
    port.on('close', () => {
      this.gone = true;
      this.finish();
      const done = this.written;
      this.written = null;
      done?.(closed());
    });
    port.start();
  }

  private finish() {
    if (this.ended || this.destroyed) return;
    this.ended = true;
    this.push(null);
  }

  override _read() {
    // The other end sends the next piece only when this one has been taken, so a large file never piles up.
    if (this.owed && !this.gone) this.port.postMessage('next');
    this.owed = false;
  }

  override _write(piece: Buffer, _encoding: string, done: (e?: Error | null) => void) {
    if (this.gone) return done(closed());
    this.written = done;
    // A copy, because a small buffer is a part of a larger one that would go along.
    this.port.postMessage(new Uint8Array(piece));
  }

  override _writev(pieces: { chunk: Buffer }[], done: (e?: Error | null) => void) {
    this._write(Buffer.concat(pieces.map((p) => p.chunk)), '', done);
  }

  override _final(done: () => void) {
    if (!this.gone) this.port.postMessage('end');
    done();
  }

  override _destroy(e: Error | null, done: (e: Error | null) => void) {
    this.gone = true;
    this.port.close();
    done(e);
  }

  /** What a socket of Node has too, and its HTTP asks for: end, and go away once everything is out. */
  destroySoon() {
    if (this.writableFinished) return void this.destroy();
    this.once('finish', () => this.destroy());
    this.end();
  }
}

/** The server as the app reaches it: a new line for each request, the key, and the port that it has for git. */
export interface Server {
  line(): Duplex;
  key: string;
  port: number;
}

const own = (server: Server) => ({ host: `127.0.0.1:${server.port}`, cookie: `${APP_COOKIE}=${server.key}` });

export interface Ask {
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: Readable | null;
}

/** One request to the server. */
export function ask(server: Server, { method, path, headers, body }: Ask): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = http.request({ method, path, headers: { ...headers, ...own(server) }, createConnection: () => server.line() });
    req.on('response', resolve);
    req.on('error', reject);
    if (body)
      pipeline(body, req, (e) => {
        if (e) reject(e);
      });
    else req.end();
  });
}

/** A websocket of the server. */
export const socket = (server: Server, path: string) =>
  new WebSocket(`ws://127.0.0.1:${server.port}${path}`, {
    headers: own(server),
    createConnection: () => server.line(),
    perMessageDeflate: false,
  } as object);
