import path from 'node:path';
import os from 'node:os';

function bool(v: string | undefined, def: boolean): boolean {
  if (v === undefined || v === '') return def;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

function int(v: string | undefined, def: number): number {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : def;
}

export interface Config {
  host: string;
  port: number;
  dataDir: string;
  /** Anyone may create an account. The first account is always allowed and becomes admin. */
  allowSignup: boolean;
  /** Owners may make links that let people in without an account. An admin can also turn this off in the app. */
  guests: boolean;
  /** Seconds before a compile is stopped. */
  compileTimeout: number;
  /** Largest upload in bytes. */
  maxUpload: number;
  /** Largest zip that becomes a project, in bytes. */
  maxImport: number;
  /** Minutes between automatic history snapshots while a project is being edited. */
  snapshotMinutes: number;
  /** Pass -shell-escape to TeX. Off by default because it lets documents run programs. */
  shellEscape: boolean;
  /** Set when Open-OverLeaf runs behind HTTPS so cookies get the Secure flag. */
  secureCookies: boolean;
  /** Single-user mode: no login screen, one local account. Good for running on your own laptop. */
  singleUser: boolean;
  /** Host names single-user mode answers to, besides localhost and IP addresses. */
  hosts: string[];
  /** 'auto' confines each compile to its own project where the system can; 'off' never does. */
  sandbox: 'auto' | 'off';
  /** Folder that projects can sync with, for Dropbox and similar. Off when empty. */
  syncDir: string | null;
  /** Let bibliography addresses point at this machine or the local network. */
  privateUrls: boolean;
  /** Let a folder on this machine be a repository to import from and sync with. */
  localGit: boolean;
  /** Whether somebody asked for that. If not, it is for the person at this computer alone. */
  localGitForAll: boolean;
  /** Let that person sync a project with any folder of this computer. `onlyHere` and `fromThisComputer` are the other conditions. */
  anyFolder: boolean;
  /** Git servers on the local network that projects may sync with, each as a name or an address, with a port or without. */
  gitHosts: string[];
  /** Address, model and key of an OpenAI-style chat server for writing help. An admin can also set these in the app. */
  aiUrl: string;
  aiModel: string;
  aiKey: string;
  /** In the desktop app, what its window brings with every request. Without it any program or web page on the computer could read the papers. */
  key: string | null;
  /** In the desktop app, the version of a newer release when it has found one. */
  newer?: () => string | null;
  /** Passes on sealed changes between browsers that share a project of the browser edition, and how much it keeps in bytes. */
  relay: boolean;
  relayMax: number;
  /** Proxies besides those on this machine that say where a visitor comes from. */
  trustProxy: string[];
}

/** Whether this server is meant for one person at this very computer: no sign-in, no other computer, no name for others to use. */
export const onlyHere = (c: Pick<Config, 'singleUser' | 'host' | 'hosts'>) => c.singleUser && isLoopback(c.host) && !c.hosts.length;

/** Whether a name or an address stands for this computer itself. */
export function isLoopback(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^(::ffff:)?127(\.\d{1,3}){3}$/.test(h);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const maxUpload = int(env.OPEN_OVERLEAF_MAX_UPLOAD_MB, 50) * 1024 * 1024;
  const host = env.OPEN_OVERLEAF_HOST ?? '127.0.0.1';
  const singleUser = bool(env.OPEN_OVERLEAF_SINGLE_USER, false);
  const list = (v: string | undefined) =>
    (v ?? '')
      .toLowerCase()
      .split(/[\s,]+/)
      .filter(Boolean);
  const hosts = list(env.OPEN_OVERLEAF_HOSTS);
  return {
    host,
    port: int(env.OPEN_OVERLEAF_PORT ?? env.PORT, 3210),
    dataDir: path.resolve(env.OPEN_OVERLEAF_DATA_DIR ?? path.join(os.homedir(), '.open-overleaf')),
    allowSignup: bool(env.OPEN_OVERLEAF_ALLOW_SIGNUP, false),
    guests: bool(env.OPEN_OVERLEAF_GUESTS, true),
    compileTimeout: int(env.OPEN_OVERLEAF_COMPILE_TIMEOUT, 240),
    maxUpload,
    // Whoever raised only the other one before this one existed still gets what they asked for.
    maxImport: Math.max(maxUpload, int(env.OPEN_OVERLEAF_MAX_IMPORT_MB, 500) * 1024 * 1024),
    snapshotMinutes: int(env.OPEN_OVERLEAF_SNAPSHOT_MINUTES, 5),
    shellEscape: bool(env.OPEN_OVERLEAF_SHELL_ESCAPE, false),
    secureCookies: bool(env.OPEN_OVERLEAF_SECURE_COOKIES, false),
    singleUser,
    hosts,
    sandbox: env.OPEN_OVERLEAF_SANDBOX === 'off' ? 'off' : 'auto',
    syncDir: env.OPEN_OVERLEAF_SYNC_DIR ? path.resolve(env.OPEN_OVERLEAF_SYNC_DIR) : null,
    privateUrls: bool(env.OPEN_OVERLEAF_PRIVATE_URLS, singleUser),
    // One person at their own computer can read these folders anyway. A host name means that others come in from outside.
    localGit: bool(env.OPEN_OVERLEAF_LOCAL_GIT, onlyHere({ singleUser, host, hosts })),
    localGitForAll: bool(env.OPEN_OVERLEAF_LOCAL_GIT, false),
    anyFolder: bool(env.OPEN_OVERLEAF_ANY_FOLDER, true),
    gitHosts: list(env.OPEN_OVERLEAF_GIT_HOSTS),
    aiUrl: (env.OPEN_OVERLEAF_AI_URL ?? '').replace(/\/+$/, ''),
    aiModel: env.OPEN_OVERLEAF_AI_MODEL ?? '',
    aiKey: env.OPEN_OVERLEAF_AI_KEY ?? '',
    key: null,
    relay: bool(env.OPEN_OVERLEAF_RELAY, false),
    relayMax: int(env.OPEN_OVERLEAF_RELAY_MB, 2000) * 1024 * 1024,
    trustProxy: list(env.OPEN_OVERLEAF_TRUST_PROXY),
  };
}
