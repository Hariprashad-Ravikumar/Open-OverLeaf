import type { WebSocket } from 'ws';

export interface PresenceUser {
  id: string;
  name: string;
  /** File the user has open, if they shared it. */
  file?: string;
  color: string;
}

interface Client {
  ws: WebSocket;
  user: PresenceUser;
}

/** Project-wide JSON events: file tree changed, compile finished, sync state, who is online. */
export class EventHub {
  private rooms = new Map<string, Set<Client>>();

  join(projectId: string, ws: WebSocket, user: PresenceUser) {
    let room = this.rooms.get(projectId);
    if (!room) {
      room = new Set();
      this.rooms.set(projectId, room);
    }
    const client: Client = { ws, user };
    room.add(client);
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg?.type === 'focus' && (typeof msg.file === 'string' || msg.file === null)) {
          client.user.file = msg.file ?? undefined;
          this.sendPresence(projectId);
        } else if (msg?.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong' }));
        }
      } catch {
        /* ignore */
      }
    });
    ws.on('close', () => {
      room!.delete(client);
      if (room!.size === 0) this.rooms.delete(projectId);
      else this.sendPresence(projectId);
    });
    this.sendPresence(projectId);
  }

  emit(projectId: string, event: Record<string, unknown>) {
    const room = this.rooms.get(projectId);
    if (!room) return;
    const data = JSON.stringify(event);
    for (const c of room) if (c.ws.readyState === c.ws.OPEN) c.ws.send(data);
  }

  online(projectId: string): PresenceUser[] {
    const seen = new Map<string, PresenceUser>();
    for (const c of this.rooms.get(projectId) ?? []) seen.set(c.user.id, c.user);
    return [...seen.values()];
  }

  /** Tells one person something, in every project they have open or in just one. */
  tell(userId: string, event: Record<string, unknown>, projectId?: string) {
    const data = JSON.stringify(event);
    for (const [id, room] of this.rooms)
      if (!projectId || id === projectId) for (const c of room) if (c.user.id === userId && c.ws.readyState === c.ws.OPEN) c.ws.send(data);
  }

  /** Disconnects one user from a project, for example after they lose access. */
  kick(projectId: string, userId?: string, code = 4403, reason = 'Access removed') {
    for (const c of this.rooms.get(projectId) ?? []) if (!userId || c.user.id === userId) c.ws.close(code, reason);
  }

  private sendPresence(projectId: string) {
    this.emit(projectId, { type: 'presence', users: this.online(projectId) });
  }
}

/** Each has a contrast of 4.5 to 1 or more with the white letters on it. */
const COLORS = ['#e11d48', '#2563eb', '#15803d', '#b45309', '#7c3aed', '#0e7490', '#db2777', '#4d7c0f', '#c2410c', '#4f46e5'];

export function colorFor(id: string): string {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}
