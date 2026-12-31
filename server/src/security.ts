import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import { isLoopback } from './config.js';

export function newId(bytes = 12): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

/** Lets something happen only so many times for one address or person in a stretch of time. */
export class Limiter {
  private seen = new Map<string, { count: number; until: number }>();

  constructor(
    private max: number,
    private windowMs: number,
    private message = 'That was a lot in a short time. Wait a few minutes and try again.',
  ) {}

  hit(key: string) {
    const now = Date.now();
    if (this.seen.size > 5000) for (const [k, s] of this.seen) if (s.until < now) this.seen.delete(k);
    let s = this.seen.get(key);
    if (!s || s.until < now) this.seen.set(key, (s = { count: 0, until: now + this.windowMs }));
    if (++s.count > this.max) throw Object.assign(new Error(this.message), { status: 429 });
  }
}

/** What programs add that pass a request on for somebody else. */
const PASSED_ON = /^(forwarded|via|x-(forwarded|original|envoy)-?.*|x-real-ip|x-(cluster-)?client-ip|true-client-ip|(cf|fastly|fly)-.*)$/;

/**
 * Whether a request comes from a browser on this computer, with nothing in between. In single-user mode there is no sign-in,
 * so what reaches beyond the projects is for that person alone. A program in front that hides itself can't be told apart.
 */
export function fromThisComputer(req: IncomingMessage): boolean {
  const { host, origin } = req.headers;
  const here = (url: string) => URL.canParse(url) && isLoopback(new URL(url).hostname);
  return (
    isLoopback(req.socket.remoteAddress ?? '') &&
    here(`http://${host}`) &&
    (origin === undefined || here(origin)) &&
    !Object.keys(req.headers).some((h) => PASSED_ON.test(h))
  );
}

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = crypto.scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return crypto.timingSafeEqual(expected, actual);
}

/**
 * Encrypts secrets at rest (GitHub tokens) with a key kept in the data directory.
 * This protects tokens in a copied database file; it does not protect against someone
 * who can read the whole data directory.
 */
export class SecretBox {
  private key: Buffer;

  constructor(dataDir: string) {
    const keyPath = path.join(dataDir, 'secret.key');
    if (fs.existsSync(keyPath)) {
      this.key = Buffer.from(fs.readFileSync(keyPath, 'utf8').trim(), 'base64');
    } else {
      this.key = crypto.randomBytes(32);
      fs.writeFileSync(keyPath, this.key.toString('base64'), { mode: 0o600 });
    }
  }

  seal(plain: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), enc.toString('base64')].join('.');
  }

  open(sealed: string): string {
    const [v, ivB64, tagB64, encB64] = sealed.split('.');
    if (v !== 'v1') throw new Error('Unknown secret format');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(encB64, 'base64')), decipher.final()]).toString('utf8');
  }
}
