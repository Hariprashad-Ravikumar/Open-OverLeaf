import type { Request, Response, NextFunction } from 'express';
import type { DB, UserRow } from './db.js';
import { getSetting } from './db.js';
import type { Config } from './config.js';
import { hashPassword, newId, verifyPassword } from './security.js';

export const COOKIE = 'recto_session';
const SESSION_DAYS = 30;

declare module 'express-serve-static-core' {
  interface Request {
    user?: UserRow;
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export class Auth {
  private attempts = new Map<string, { count: number; until: number }>();

  constructor(
    private db: DB,
    private config: Config,
  ) {}

  userCount(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  }

  signupAllowed(): boolean {
    const v = getSetting(this.db, 'allow_signup');
    return v === undefined ? this.config.allowSignup : v === '1';
  }

  createUser(input: { username: string; name?: string; email?: string; password: string; admin?: boolean }): UserRow {
    const username = String(input.username ?? '').trim();
    if (!/^[A-Za-z0-9_.-]{2,40}$/.test(username))
      throw Object.assign(new Error('Usernames use 2 to 40 letters, numbers, dots, dashes or underscores'), { status: 400 });
    if (String(input.password ?? '').length < 8) throw Object.assign(new Error('Passwords need at least 8 characters'), { status: 400 });
    const exists = this.db.prepare('SELECT 1 FROM users WHERE username = ?').get(username);
    if (exists) throw Object.assign(new Error('That username is taken'), { status: 409 });
    const id = newId(9);
    this.db.prepare('INSERT INTO users (id, username, name, email, password_hash, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      id,
      username,
      String(input.name ?? '')
        .trim()
        .slice(0, 100) || username,
      String(input.email ?? '')
        .trim()
        .slice(0, 200),
      hashPassword(input.password),
      input.admin ? 1 : 0,
      Date.now(),
    );
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as UserRow;
  }

  /** Throws after too many failures for one username or address. */
  checkLogin(username: string, password: string, ip: string): UserRow {
    const now = Date.now();
    for (const key of [`u:${username.toLowerCase()}`, `ip:${ip}`]) {
      const a = this.attempts.get(key);
      if (a && a.until > now) throw Object.assign(new Error('Too many attempts. Wait a minute and try again.'), { status: 429 });
    }
    const user = this.db.prepare('SELECT * FROM users WHERE username = ?').get(username) as unknown as UserRow | undefined;
    if (!user || !verifyPassword(password, user.password_hash)) {
      for (const key of [`u:${username.toLowerCase()}`, `ip:${ip}`]) {
        const a = this.attempts.get(key) ?? { count: 0, until: 0 };
        a.count++;
        if (a.count >= 8) {
          a.until = now + 60_000;
          a.count = 0;
        }
        this.attempts.set(key, a);
      }
      throw Object.assign(new Error('Wrong username or password'), { status: 401 });
    }
    this.attempts.delete(`u:${username.toLowerCase()}`);
    return user;
  }

  startSession(res: Response, user: UserRow) {
    const id = newId(32);
    const now = Date.now();
    this.db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(id, user.id, now, now + SESSION_DAYS * 86400_000);
    res.cookie(COOKIE, id, { httpOnly: true, sameSite: 'lax', secure: this.config.secureCookies, maxAge: SESSION_DAYS * 86400_000, path: '/' });
  }

  endSession(req: Request, res: Response) {
    const id = parseCookies(req.headers.cookie)[COOKIE];
    if (id) this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    res.clearCookie(COOKIE, { path: '/' });
  }

  userFromCookie(cookieHeader: string | undefined): UserRow | undefined {
    if (this.config.singleUser) return this.singleUser();
    const id = parseCookies(cookieHeader)[COOKIE];
    if (!id) return undefined;
    const row = this.db.prepare('SELECT u.*, s.expires_at AS s_exp FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?').get(id) as unknown as
      (UserRow & { s_exp: number }) | undefined;
    if (!row || row.s_exp < Date.now()) return undefined;
    const { s_exp: _exp, ...user } = row;
    return user as UserRow;
  }

  /** In single-user mode everything runs as one local admin account. */
  singleUser(): UserRow {
    let u = this.db.prepare('SELECT * FROM users ORDER BY created_at LIMIT 1').get() as unknown as UserRow | undefined;
    if (!u) u = this.createUser({ username: 'me', name: 'Me', password: newId(24), admin: true });
    return u;
  }

  middleware = (req: Request, _res: Response, next: NextFunction) => {
    req.user = this.userFromCookie(req.headers.cookie);
    next();
  };
}

export function requireUser(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    res.status(401).json({ error: 'Please sign in' });
    return;
  }
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.user?.is_admin) {
    res.status(403).json({ error: 'Admins only' });
    return;
  }
  next();
}

export function publicUser(u: UserRow) {
  return { id: u.id, username: u.username, name: u.name, email: u.email, isAdmin: !!u.is_admin, githubLogin: u.github_login, hasGithubToken: !!u.github_token };
}
