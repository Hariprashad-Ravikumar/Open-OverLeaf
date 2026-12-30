import { useEffect, useState } from 'react';
import type { Awareness } from 'y-protocols/awareness';
import { WebsocketProvider } from 'y-websocket';
import type * as Y from 'yjs';

/** The connection that keeps an open file in step with everyone else's copy. */
export interface DocLink {
  awareness: Awareness;
  synced: boolean;
  on(event: 'status' | 'connection-close', fn: (e: never) => void): void;
  once(event: 'sync', fn: () => void): void;
  connect(): void;
  disconnect(): void;
  destroy(): void;
}

/** News about a project: files that changed, compiles, who is here. A WebSocket, or something that acts like one. */
export type EventLink = Pick<WebSocket, 'readyState' | 'send' | 'close' | 'onopen' | 'onmessage' | 'onclose'>;

const ws = () => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;

/**
 * Where live data comes from. This is the server, and client/src/local/index.ts puts the browser
 * itself in its place in the edition that has no server.
 */
export const live = {
  events: (projectId: string): EventLink => new WebSocket(`${ws()}/events/${projectId}`),
  doc: (projectId: string, docId: string, ydoc: Y.Doc): DocLink =>
    new WebsocketProvider(`${ws()}/doc`, `${projectId}/${docId}`, ydoc, { disableBc: true, maxBackoffTime: 5000 }) as unknown as DocLink,
  /** An address for a picture or a PDF of the project that an element can show. */
  file: (url: string): string | Promise<string> => url,
};

/** News from the edition without a server, for the page to show. */
export const here = {
  /** The part of LaTeX that is being fetched. */
  fetching: null as string | null,
  /** False when the browser refuses to keep anything, as some private windows do. */
  keeps: true,
  problem: null as string | null,
};
const watchers = new Set<() => void>();
export function tellHere(change: Partial<typeof here>) {
  Object.assign(here, change);
  for (const fn of watchers) fn();
}
export function useHere(): typeof here {
  const [, again] = useState(0);
  useEffect(() => {
    const fn = () => again((n) => n + 1);
    watchers.add(fn);
    return () => void watchers.delete(fn);
  }, []);
  return here;
}

/** The address of a project file for an element that shows it, once there is one. */
export function useFile(url: string | null): string | undefined {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    if (url === null) return setSrc(undefined);
    let off = false;
    let mine = '';
    void Promise.resolve(live.file(url)).then(
      (s) => {
        if (s.startsWith('blob:')) mine = s;
        if (off) URL.revokeObjectURL(mine);
        else setSrc(s);
      },
      () => off || setSrc(undefined),
    );
    return () => {
      off = true;
      if (mine) URL.revokeObjectURL(mine);
    };
  }, [url]);
  return src;
}
