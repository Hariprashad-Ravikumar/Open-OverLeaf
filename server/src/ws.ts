import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { holdsKey, type Auth } from './auth.js';
import type { Config } from './config.js';
import type { Workspace } from './service.js';
import { CLOSE_DOC_REPLACED, CLOSE_FORBIDDEN, rights } from './collab.js';
import { colorIn } from './colors.js';
import type { RelayServer } from './relay.js';

/** Refuses websocket connections started by other sites (cross-site websocket hijacking). */
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // non-browser clients
  try {
    const o = new URL(origin);
    const host = req.headers['x-forwarded-host'] ?? req.headers.host;
    return o.host === host;
  } catch {
    return false;
  }
}

export function attachWebSockets(server: Server, core: Workspace, auth: Auth, config: Config, relay: RelayServer | null = null) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });

  // Keep idle connections alive through proxies, and drop dead ones.
  const alive = new WeakMap<WebSocket, boolean>();
  const ping = setInterval(() => {
    for (const ws of wss.clients) {
      if (alive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
  }, 30_000);
  wss.on('close', () => clearInterval(ping));

  const accept = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (!holdsKey(config, req.headers.cookie)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    const parts = url.pathname.split('/').filter(Boolean); // ws, doc|events, projectId, docId
    if (parts[0] !== 'ws' || !sameOrigin(req)) {
      socket.destroy();
      return;
    }
    const user = auth.userFromCookie(req.headers.cookie);
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    const projectId = parts[2];
    const role = projectId ? core.role(projectId, user.id) : null;
    wss.handleUpgrade(req, socket, head, (ws) => {
      // Bytes that are no websocket message, or a line that breaks. Without a listener this would end the server.
      ws.on('error', () => ws.terminate());
      alive.set(ws, true);
      ws.on('pong', () => alive.set(ws, true));
      if (!role) {
        ws.close(CLOSE_FORBIDDEN, 'No access');
        return;
      }
      if (parts[1] === 'events') {
        ws.on('close', () => core.left(projectId, user.id));
        core.events.join(projectId, ws, { id: user.id, name: user.name || user.username, color: colorIn(core.db, projectId, user.id) });
        core.joined(projectId, user.id);
        return;
      }
      if (parts[1] === 'doc' && parts[3]) {
        const doc = core.docs.get(projectId, parts[3]);
        if (!doc) {
          // The server restarted or the doc was dropped; the client asks for a fresh docId.
          ws.close(CLOSE_DOC_REPLACED, 'Reopen the file');
          return;
        }
        core.docs.attach(doc, ws, { id: user.id, name: user.name, guest: !!user.guest, ...rights(role) });
        return;
      }
      ws.close(1008, 'Unknown channel');
    });
  };

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    // From here on the web server no longer listens for errors of this connection.
    socket.on('error', () => socket.destroy());
    try {
      // The relay is open to every web page and knows no cookie, so it comes before the checks that are about those.
      if (/^\/relay(\/|$)/.test(req.url ?? '')) {
        if (relay) return relay.upgrade(req, socket, head);
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        return void socket.destroy();
      }
      accept(req, socket, head);
    } catch (e) {
      // Such as an address that is none. Anybody can send one, signed in or not.
      console.error('[ws]', (e as Error).message);
      socket.destroy();
    }
  });
  return wss;
}
