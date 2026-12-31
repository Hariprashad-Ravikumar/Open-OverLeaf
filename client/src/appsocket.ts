/** What the desktop app gives its page. desktop/src/preload.ts has the other side. */
interface Desktop {
  connect?: (path: string, hear: (what: Heard) => void) => { send(data: string | Uint8Array): void; close(): void };
}
type Heard = { open: true } | { data: string | Uint8Array<ArrayBuffer> } | { closed: number; reason: string };

const connect = () => (window as { desktop?: Desktop }).desktop?.connect;

/** Whether the page is in the desktop app, where nothing between it and the server goes over the network. */
export const inApp = () => !!connect();

/** In the desktop app, in place of a WebSocket: as much of one as the page uses, over the app's own line to its server. */
export class AppSocket {
  static readonly OPEN = 1;
  readonly OPEN = 1;
  readyState: 0 | 1 | 2 | 3 = 0;
  binaryType = 'arraybuffer';
  onopen: WebSocket['onopen'] = null;
  onmessage: WebSocket['onmessage'] = null;
  onerror: WebSocket['onerror'] = null;
  onclose: WebSocket['onclose'] = null;
  private line;

  constructor(path: string) {
    const me = this as unknown as WebSocket;
    this.line = connect()!(path, (what) => {
      if ('open' in what) {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.onopen?.call(me, new Event('open'));
      } else if ('data' in what) {
        if (this.readyState !== 1) return;
        const { data } = what;
        // The usual one gives a buffer that holds this message and nothing else.
        const whole = typeof data === 'string' ? data : data.byteLength === data.buffer.byteLength ? data.buffer : data.slice().buffer;
        this.onmessage?.call(me, new MessageEvent('message', { data: whole }));
      } else {
        if (this.readyState === 3) return;
        this.readyState = 3;
        this.onclose?.call(me, new CloseEvent('close', { code: what.closed, reason: what.reason, wasClean: what.closed !== 1006 }));
      }
    });
  }

  send(data: Parameters<WebSocket['send']>[0]) {
    if (this.readyState === 1) this.line.send(data as string | Uint8Array);
  }

  close() {
    if (this.readyState > 1) return;
    this.readyState = 2;
    this.line.close();
  }
}
