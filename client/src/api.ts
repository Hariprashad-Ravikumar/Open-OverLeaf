import type { HostName } from '../../shared/githosts.js';
import type { symbolsOf } from '../../shared/project.js';
import { tooLarge, type UploadLimits } from '../../shared/uploads.js';
import type { SharingState } from '../../shared/sharing.js';
import type { WordGoal } from '../../shared/words.js';

/** What the server takes at most, once it has said so. */
let limits: UploadLimits | undefined;
export const setLimits = (l: UploadLimits | undefined) => void (limits = l);

/** Throws before anything is sent when it would be refused for its size anyway. */
export function checkSize(url: string, size: number) {
  const why = tooLarge(url, size, limits);
  if (why) throw new ApiError(why, 413);
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    /** The field in the form that it is about, if the server says so. */
    public field?: string,
  ) {
    super(message);
  }
}

const NO_SERVER = 'The server cannot be reached. Check your connection, then try again.';
/** True when an answer never came: there is no connection, or the server behind the address is down. */
export const isOffline = (e: unknown) => e instanceof ApiError && e.status === 0;

/** Asks the server. When no answer comes the error has the status 0, whichever way the browser puts it. */
async function ask(url: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError(NO_SERVER, 0);
  }
  // A web server in front of this one says so when there is nothing behind it. Our own errors are JSON.
  if (res.status >= 502 && !res.headers.get('content-type')?.includes('json')) throw new ApiError(NO_SERVER, 0);
  return res;
}

export async function api<T = any>(method: string, url: string, body?: unknown, opts: { raw?: boolean; signal?: AbortSignal } = {}): Promise<T> {
  const headers: Record<string, string> = { 'X-Open-Overleaf': '1' };
  let payload: BodyInit | undefined;
  if (body !== undefined) {
    if (opts.raw) {
      headers['Content-Type'] = 'application/octet-stream';
      payload = body as BodyInit;
      checkSize(url, body instanceof Blob ? body.size : ((body as Uint8Array).byteLength ?? 0));
    } else {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
  }
  const res = await ask(url, { method, headers, body: payload, credentials: 'same-origin', signal: opts.signal });
  const type = res.headers.get('content-type') ?? '';
  const data = type.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    const msg = typeof data === 'object' && data && 'error' in data ? String((data as any).error) : `That did not work (${res.status}). Try again.`;
    if (res.status === 401 && !url.startsWith('/api/login') && !location.pathname.startsWith('/login')) {
      location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
    }
    throw new ApiError(msg, res.status, data?.field);
  }
  return data as T;
}

/** Fetches a file and hands it to the browser to keep, so that a refusal can be shown on the page. */
export async function saveFile(url: string): Promise<string> {
  const res = await ask(url);
  if (!res.ok)
    throw new ApiError(
      ((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `That did not work (${res.status}). Try again.`,
      res.status,
    );
  const link = URL.createObjectURL(await res.blob());
  const name = decodeURIComponent(
    /filename\*=UTF-8''(.+)$/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? res.headers.get('x-file-name') ?? 'download',
  );
  Object.assign(document.createElement('a'), { href: link, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(link), 60_000);
  return name;
}

export const get = <T = any>(url: string, signal?: AbortSignal) => api<T>('GET', url, undefined, { signal });
export const post = <T = any>(url: string, body?: unknown) => api<T>('POST', url, body ?? {});
export const patch = <T = any>(url: string, body?: unknown) => api<T>('PATCH', url, body ?? {});
export const del = <T = any>(url: string) => api<T>('DELETE', url);

export interface User {
  id: string;
  username: string;
  name: string;
  email: string;
  isAdmin: boolean;
  /** Came through a link and has no account. */
  guest?: boolean;
  githubLogin: string | null;
  hasGithubToken: boolean;
  /** The color others see this person in. */
  color?: string;
}

export interface Status {
  version: string;
  needsSetup: boolean;
  singleUser: boolean;
  /** The desktop app, whose server only its own window can reach. */
  desktop?: boolean;
  /** In the desktop app, where git and assistants on this computer reach its server. The page itself has another way. */
  address?: string;
  /** In the desktop app, the version of a newer release. */
  newer?: string;
  allowSignup: boolean;
  /** Whether links may let people in without an account. */
  guests?: boolean;
  signedIn: boolean;
  sandboxed: boolean;
  /** Missing in the edition without a server, which takes what the browser has room for. */
  limits?: UploadLimits;
  tex: {
    latexmk: boolean;
    synctex: boolean;
    latexdiff?: boolean;
    pandoc?: boolean;
    engines: Record<string, boolean>;
    version: string | null;
    /** Programs that some papers need and this server doesn't have. */
    missing?: { name: string; for: string }[];
  };
}

export interface TreeEntry {
  path: string;
  type: 'file' | 'dir';
  size: number;
  mtime: number;
  text: boolean;
}

export type Role = 'owner' | 'editor' | 'reviewer' | 'viewer';

export interface Member {
  id: string;
  username: string;
  name: string;
  role: Role;
  color: string;
  guest: boolean;
}

/** A folder on a disk that a project is in step with. */
export interface FolderInfo {
  available: boolean;
  /** Whether the owner chooses the folder. Otherwise all projects have theirs in one place on the server. */
  anywhere: boolean;
  /** Whether the server has one place for the folders of all projects. */
  shared?: boolean;
  folder: string | null;
  /**
   * `gone`: the disk isn't there. `refused`: something in it can't be read or written. `asks`: the browser wants to be asked
   * again, as after each start. `empty`: the project's files were gone at once, so nothing happens before someone says what
   * that means. `off`: the server was started with settings that don't allow this folder. `taken`: another copy
   * of this shared project is in step with it. `merge`: git has an open merge here, and the folder waits for its end.
   */
  state?: 'ok' | 'gone' | 'refused' | 'asks' | 'empty' | 'off' | 'taken' | 'merge';
  why?: string;
  /** Files of a project that is or was shared which stay out of the folder, because a program could run them. */
  apart?: string[];
  /** Files of the folder that don't come into such a project. */
  outside?: string[];
}

export interface ProjectInfo {
  id: string;
  name: string;
  role: Role;
  mainFile: string;
  compiler: string;
  trackAll: boolean;
  /** The language of the spelling check, "off", or null to go by the document. */
  spelling: string | null;
  /** The language that the document says it is in. */
  language: string | null;
  /** Whether this server lets the owner make links that need no account. */
  guestLinks: boolean;
  /** The role this person has asked the owner for. */
  asked: 'editor' | 'reviewer' | null;
  wordGoal: WordGoal | null;
  ai: boolean;
  folderSync: FolderInfo;
  remote: string | null;
  branch: string | null;
  tree: TreeEntry[];
  members: Member[];
  me: User & { color: string };
  lastCompile: { status: string; buildId: string; pdf: boolean } | null;
  /** How a project of the browser edition is shared, or null while it isn't. */
  sharing?: SharingState | null;
}

export interface LogEntry {
  severity: 'error' | 'warning' | 'typesetting';
  message: string;
  file: string | null;
  line: number | null;
  context: string;
  hint?: string;
}

/** A message as a person would say it. The severity already says it is an error. */
export const plain = (e: LogEntry) => e.message.replace(/^(LaTeX|Package \S+|Class \S+) Error: /, '').replace(/`([^`']*)'/g, '“$1”');

export interface CompileResult {
  status: 'success' | 'failure' | 'timeout' | 'error';
  buildId: string;
  durationMs: number;
  pdf: boolean;
  pages?: number;
  /** The chapter, when only one was set. */
  part?: string | null;
  /** The pictures were left out. */
  draft?: boolean;
  entries: LogEntry[];
  output: string;
}

export interface HistoryEntry {
  sha: string;
  kind: 'snapshot' | 'commit';
  author: string;
  email: string;
  time: number;
  message: string;
  parent: string | null;
  files: { status: string; path: string }[];
  name?: string | null;
}

export interface SyncStatus {
  linked: boolean;
  remote: string | null;
  web: string | null;
  /** Null for an address that nobody here knows more about. */
  host: HostName | null;
  branch: string | null;
  changes: { path: string; change: string }[];
  ahead: number;
  behind: number;
  remoteExists: boolean;
  merging: boolean;
  conflicts: string[];
  lastSyncAt: number | null;
  hasToken: boolean;
  fetchError: string | null;
}

export interface SyncSummary {
  state: 'ok' | 'conflict' | 'nothing';
  committed: string | null;
  pulled: number;
  pushed: boolean;
  conflicts: string[];
  message: string;
}

export interface Comment {
  id: string;
  threadId: string;
  /** Empty for a comment on the whole paper. */
  file: string;
  anchor: string;
  quote: string;
  body: string;
  createdAt: number;
  /** When its author last changed it. */
  editedAt?: number | null;
  resolved: number;
  userId: string;
  userName: string;
  /** Names of the people the text mentions, by id. */
  names?: Record<string, string>;
  /** What stood there when it was made on the page. */
  source?: string;
}

export type Symbols = ReturnType<typeof symbolsOf>;

export function timeAgo(ms: number): string {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d} d ago`;
  return new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}
