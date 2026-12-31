import { ipcMain, protocol, session, type MessagePortMain, type WebFrameMain } from 'electron';
import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import type { Keeper } from './keeper.js';
import { ask, socket } from './line.js';

/**
 * The address of the app's page. It is no place on the network: this process answers it and passes everything on to the server
 * over a line between the two. So it stays the same whatever port the server has, and no other program can stand in for it.
 */
const SCHEME = 'open-overleaf';
export const PAGE = `${SCHEME}://app`;

/** Before the app is ready. The page needs what a page on https has, such as copying and workers. */
export function nameScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } },
  ]);
}

export const isOwn = (url: string) => url === PAGE || url.startsWith(`${PAGE}/`);

/** These belong to one connection, or are the app's to set. */
const LEFT_OUT = /^(host|cookie|set-cookie|connection|keep-alive|transfer-encoding|accept-encoding|origin|referer|sec-.*)$/;
const NO_BODY = new Set([204, 205, 304]);

const answer = (r: IncomingMessage, method: string) => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(r.headers)) if (!LEFT_OUT.test(name)) headers.set(name, String(value));
  const status = r.statusCode ?? 500;
  if (method === 'HEAD' || NO_BODY.has(status)) {
    r.resume();
    return new Response(null, { status, headers });
  }
  return new Response(Readable.toWeb(r) as globalThis.ReadableStream, { status, headers });
};

/** Answers the page. What it asks while the server is down waits until it runs again. */
export function servePage(keeper: Keeper) {
  protocol.handle(SCHEME, async (request) => {
    if (!isOwn(request.url)) return new Response(null, { status: 404 });
    try {
      await keeper.whenUp();
      const headers = Object.fromEntries([...request.headers].filter(([name]) => !LEFT_OUT.test(name)));
      const body = request.body && Readable.fromWeb(request.body as ReadableStream);
      const path = request.url.slice(PAGE.length).replace(/#.*/s, '') || '/';
      return answer(await ask(keeper, { method: request.method, path, headers, body }), request.method);
    } catch (e) {
      console.error('[page]', (e as Error).message);
      // For the page this is a lost connection.
      return Response.error();
    }
  });

  // Nothing that a page loads goes to the network, whatever its address. What the app itself asks, such as for a newer version, belongs to no page.
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (details, go) =>
    go({ cancel: details.webContentsId !== undefined }),
  );

  // A page at an address of its own has no websockets, so these come as messages. The preload script has the other end.
  ipcMain.on('connect', (e, path: unknown) => {
    const [port] = e.ports;
    if (!port) return;
    if (!fromPage(e.senderFrame) || typeof path !== 'string' || !path.startsWith('/ws/')) return port.close();
    void connect(keeper, path, port);
  });
}

/** Whether a message comes from the app's own page and not from a frame in it. */
export const fromPage = (frame: WebFrameMain | null) => !!frame && !frame.parent && isOwn(frame.url);

async function connect(keeper: Keeper, path: string, port: MessagePortMain) {
  let end = () => {};
  let gone = false;
  port.on('close', () => ((gone = true), end()));
  port.start();
  await keeper.whenUp();
  if (gone) return;
  try {
    const ws = socket(keeper, path);
    end = () => ws.terminate();
    ws.on('open', () => port.postMessage({ open: true }));
    ws.on('message', (data: Buffer, binary) => port.postMessage({ data: binary ? new Uint8Array(data) : data.toString() }));
    // "close" comes after it.
    ws.on('error', (e) => console.error('[page]', e.message));
    ws.on('close', (code, reason) => {
      if (gone) return;
      port.postMessage({ closed: code, reason: reason.toString() });
    });
    port.on('message', ({ data }) => {
      if (data === null) ws.close();
      else if (ws.readyState === ws.OPEN) ws.send(data);
    });
  } catch (e) {
    console.error('[page]', (e as Error).message);
    port.postMessage({ closed: 1006, reason: '' });
  }
}
