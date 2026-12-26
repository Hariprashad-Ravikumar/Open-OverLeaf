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
  /** Seconds before a compile is stopped. */
  compileTimeout: number;
  /** Largest upload in bytes. */
  maxUpload: number;
  /** Minutes between automatic history snapshots while a project is being edited. */
  snapshotMinutes: number;
  /** Pass -shell-escape to TeX. Off by default because it lets documents run programs. */
  shellEscape: boolean;
  /** Set when Recto runs behind HTTPS so cookies get the Secure flag. */
  secureCookies: boolean;
  /** Single-user mode: no login screen, one local account. Good for running on your own laptop. */
  singleUser: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    host: env.RECTO_HOST ?? '127.0.0.1',
    port: int(env.RECTO_PORT ?? env.PORT, 3210),
    dataDir: path.resolve(env.RECTO_DATA_DIR ?? path.join(os.homedir(), '.recto')),
    allowSignup: bool(env.RECTO_ALLOW_SIGNUP, false),
    compileTimeout: int(env.RECTO_COMPILE_TIMEOUT, 120),
    maxUpload: int(env.RECTO_MAX_UPLOAD_MB, 50) * 1024 * 1024,
    snapshotMinutes: int(env.RECTO_SNAPSHOT_MINUTES, 5),
    shellEscape: bool(env.RECTO_SHELL_ESCAPE, false),
    secureCookies: bool(env.RECTO_SECURE_COOKIES, false),
    singleUser: bool(env.RECTO_SINGLE_USER, false),
  };
}
