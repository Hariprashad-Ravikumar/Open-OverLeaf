import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function newId(bytes = 12): string {
  return crypto.randomBytes(bytes).toString('base64url');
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
