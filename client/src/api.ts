import type { Citation } from '../../shared/bibtex';

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export async function api<T = any>(method: string, url: string, body?: unknown, opts: { raw?: boolean; signal?: AbortSignal } = {}): Promise<T> {
  const headers: Record<string, string> = { 'X-Open-Overleaf': '1' };
  let payload: BodyInit | undefined;
  if (body !== undefined) {
    if (opts.raw) {
      headers['Content-Type'] = 'application/octet-stream';
      payload = body as BodyInit;
    } else {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
  }
  const res = await fetch(url, { method, headers, body: payload, credentials: 'same-origin', signal: opts.signal });
  const type = res.headers.get('content-type') ?? '';
  const data = type.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    const msg = typeof data === 'object' && data && 'error' in data ? String((data as any).error) : `Request failed (${res.status})`;
    if (res.status === 401 && !url.startsWith('/api/login') && !location.pathname.startsWith('/login')) {
      location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
    }
    throw new ApiError(msg, res.status);
  }
  return data as T;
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
  githubLogin: string | null;
  hasGithubToken: boolean;
}

export interface Status {
  version: string;
  needsSetup: boolean;
  singleUser: boolean;
  allowSignup: boolean;
  signedIn: boolean;
  sandboxed: boolean;
  tex: { latexmk: boolean; synctex: boolean; latexdiff?: boolean; engines: Record<string, boolean>; version: string | null };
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
}

export interface ProjectInfo {
  id: string;
  name: string;
  role: Role;
  mainFile: string;
  compiler: string;
  trackAll: boolean;
  ai: boolean;
  folderSync: { available: boolean; folder: string | null };
  remote: string | null;
  branch: string | null;
  tree: TreeEntry[];
  members: Member[];
  me: User & { color: string };
  lastCompile: { status: string; buildId: string; pdf: boolean } | null;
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
export const plain = (e: LogEntry) => e.message.replace(/^(LaTeX|Package \S+|Class \S+) Error: /, '');

export interface CompileResult {
  status: 'success' | 'failure' | 'timeout' | 'error';
  buildId: string;
  durationMs: number;
  pdf: boolean;
  pages?: number;
  /** The chapter, when only one was set. */
  part?: string | null;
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
  github: boolean;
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
  file: string;
  anchor: string;
  quote: string;
  body: string;
  createdAt: number;
  resolved: number;
  userId: string;
  userName: string;
}

export interface Symbols {
  labels: { name: string; file: string; line: number }[];
  cites: Citation[];
  commands: string[];
  environments: string[];
  files: string[];
}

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
