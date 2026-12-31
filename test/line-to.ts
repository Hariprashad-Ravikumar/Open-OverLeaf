import type { Server } from 'node:http';
import { MessageChannel, type MessagePort } from 'node:worker_threads';
import { Line, type Port } from '../desktop/src/line.js';

/** What Electron's channels have, on one of Node's. */
class Channel implements Port {
  sent = 0;
  constructor(private port: MessagePort) {}
  on(event: 'message' | 'close', fn: (e: never) => void) {
    if (event === 'close') this.port.on('close', fn as () => void);
    else this.port.on('message', (data) => (fn as (e: { data: unknown }) => void)({ data }));
  }
  postMessage(message: unknown) {
    if (message instanceof Uint8Array) this.sent += message.byteLength;
    this.port.postMessage(message);
  }
  start() {
    this.port.start();
  }
  close() {
    this.port.close();
  }
}

/** A server as the desktop app reaches it. The port is one where nobody listens, so what goes there is lost. */
export function lineTo(server: Server, key: string) {
  const ends: Channel[] = [];
  return {
    key,
    port: 1,
    line() {
      const { port1, port2 } = new MessageChannel();
      ends.push(new Channel(port2));
      server.emit('connection', new Line(ends.at(-1)!));
      return new Line(new Channel(port1));
    },
    /** How many bytes the server has sent. */
    sent: () => ends.reduce((n, e) => n + e.sent, 0),
    /** The server is gone. */
    cut: () => ends.forEach((e) => e.close()),
  };
}
