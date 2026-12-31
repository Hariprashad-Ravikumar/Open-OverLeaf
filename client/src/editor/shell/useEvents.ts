import { useEffect, useRef } from 'react';
import { live, type EventLink } from '../../live';

/** News about the project. The names are the server's. */
export type News = { type: string } & Record<string, any>;

interface Ears {
  onNews: (ev: News) => void;
  /** The connection broke, and is tried again. */
  onLost: () => void;
  /** The connection was gone, so anything may have happened. */
  onBack: () => void;
  /** This person's rights changed. */
  onRefused: () => void;
}

/** Listens to what others do in the project, and tells them which file is open here. */
export function useEvents(projectId: string, ready: boolean, file: string | null, ears: Ears) {
  const link = useRef<EventLink | null>(null);
  const now = useRef({ ...ears, file });
  now.current = { ...ears, file };

  useEffect(() => {
    if (!ready) return;
    let closed = false;
    let retry = 0;
    let dropped = false;
    let ws: EventLink;
    const open = () => {
      if (closed) return;
      ws = live.events(projectId);
      link.current = ws;
      ws.onopen = () => {
        retry = 0;
        ws.send(JSON.stringify({ type: 'focus', file: now.current.file }));
        if (dropped) now.current.onBack();
        dropped = false;
      };
      ws.onmessage = (m) => now.current.onNews(JSON.parse(m.data));
      ws.onclose = (e) => {
        if (closed) return;
        if (e.code === 4403) return now.current.onRefused();
        if (!dropped) now.current.onLost();
        dropped = true;
        setTimeout(open, Math.min(10_000, 500 * 2 ** retry++));
      };
    };
    open();
    const ping = setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send('{"type":"ping"}'), 25_000);
    return () => {
      closed = true;
      clearInterval(ping);
      ws?.close();
    };
  }, [projectId, ready]);

  useEffect(() => {
    const ws = link.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'focus', file }));
  }, [file]);
}
