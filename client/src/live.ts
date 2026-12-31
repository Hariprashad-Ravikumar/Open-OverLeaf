import { useEffect, useState } from 'react';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import type { Awareness } from 'y-protocols/awareness';
import { WebsocketProvider } from 'y-websocket';
import type * as Y from 'yjs';
import { AppSocket, inApp } from './appsocket.js';

/** The connection that keeps an open file in step with everyone else's copy. */
export interface DocLink {
  awareness: Awareness;
  synced: boolean;
  on(event: 'status' | 'connection-close' | 'stored', fn: (e: never) => void): void;
  once(event: 'sync', fn: () => void): void;
  connect(): void;
  disconnect(): void;
  destroy(): void;
  /**
   * Asks the server to say 'stored' with this number once everything sent so far is on its disk. It says 0
   * when it takes no changes from this person. Missing where the text needs no server.
   */
  ask?(n: number): void;
}

/** News about a project: files that changed, compiles, who is here. A WebSocket, or something that acts like one. */
export type EventLink = Pick<WebSocket, 'readyState' | 'send' | 'close' | 'onopen' | 'onmessage' | 'onclose'>;

/** The message for `ask`, as in server/src/collab.ts. */
const MSG_STORED = 4;

/** The usual connection of Yjs, with a question it doesn't have: has the server stored what was sent? */
export function docLink(url: string, projectId: string, docId: string, ydoc: Y.Doc, opts: object = {}): DocLink {
  const link = new WebsocketProvider(url, `${projectId}/${docId}`, ydoc, { disableBc: true, maxBackoffTime: 5000, ...opts });
  link.messageHandlers[MSG_STORED] = (_enc, dec) => link.emit('stored' as never, [decoding.readVarUint(dec)] as never);
  const ask = (n: number) => {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_STORED);
    encoding.writeVarUint(enc, n);
    if (link.ws?.readyState === 1) link.ws.send(encoding.toUint8Array(enc));
  };
  return Object.assign(link, { ask }) as unknown as DocLink;
}

const ws = () => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;

/**
 * Where live data comes from. This is the server, and client/src/local/index.ts puts the browser
 * itself in its place in the edition that has no server.
 */
export const live = {
  events: (projectId: string): EventLink => (inApp() ? new AppSocket(`/ws/events/${projectId}`) : new WebSocket(`${ws()}/events/${projectId}`)),
  doc: (projectId: string, docId: string, ydoc: Y.Doc): DocLink =>
    inApp() ? docLink('/ws/doc', projectId, docId, ydoc, { WebSocketPolyfill: AppSocket }) : docLink(`${ws()}/doc`, projectId, docId, ydoc),
  /** An address for a picture or a PDF of the project that an element can show. */
  file: (url: string): string | Promise<string> => url,
};

/** The folder windows of the browser, in the edition without a server. They only open from a press. */
export const folders = {
  /** Lets someone choose a folder. False when they closed the window. */
  choose: null as null | (() => Promise<boolean>),
  /** Asks the browser for the folder of this project again. */
  allow: null as null | ((projectId: string) => Promise<boolean>),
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
