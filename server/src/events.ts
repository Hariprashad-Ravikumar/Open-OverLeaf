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

  /** Disconnects one user from a project, for example after they lose access. */
  kick(projectId: string, userId?: string) {
    for (const c of this.rooms.get(projectId) ?? []) if (!userId || c.user.id === userId) c.ws.close(4403, 'Access removed');
  }

  private sendPresence(projectId: string) {
    this.emit(projectId, { type: 'presence', users: this.online(projectId) });
  }
}

const COLORS = ['#e11d48', '#2563eb', '#16a34a', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#4f46e5'];

export function colorFor(id: string): string {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}
