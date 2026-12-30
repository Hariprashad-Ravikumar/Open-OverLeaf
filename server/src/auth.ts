import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import type { DB, UserRow } from './db.js';
import { getSetting } from './db.js';
import type { Config } from './config.js';
import { bareName, guestName } from '../../shared/people.js';
import { hashPassword, newId, verifyPassword } from './security.js';

export const COOKIE = 'ool_session';
/** The desktop app gives its window this one, with a new value at each start. */
export const APP_COOKIE = 'ool_desktop';
/** Counted from the last visit. A guest has no way to sign in again, so their browser remembers them for longer. */
const SESSION_DAYS = 30;
const GUEST_DAYS = 180;
const lasts = (user: { guest: number }) => (user.guest ? GUEST_DAYS : SESSION_DAYS) * 86400_000;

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

/** Whether a request comes from the desktop app's own window. Everywhere else there is no key, and every request may go on. */
export function holdsKey(config: Pick<Config, 'key'>, cookieHeader: string | undefined): boolean {
  if (config.key === null) return true;
  const given = parseCookies(cookieHeader)[APP_COOKIE] ?? '';
  const hash = (s: string) => crypto.createHash('sha256').update(s).digest();
  // Through a hash both have the same length, so the time it takes says nothing about the key. An empty key opens nothing.
  return crypto.timingSafeEqual(hash(given), hash(config.key)) && config.key.length >= 32;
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

  /** Whether links may let people in without an account. The setting of the server's own environment comes first. */
  guestsAllowed(): boolean {
    return this.config.guests && !this.config.singleUser && getSetting(this.db, 'allow_guests') !== '0';
  }

  /** A username and password that can be used here, or an error that says why not. */
  private checkAccount(input: { username?: unknown; password?: unknown }): string {
    const username = String(input.username ?? '').trim();
    if (!/^[A-Za-z0-9_.-]{2,40}$/.test(username))
      throw Object.assign(new Error('Usernames use 2 to 40 letters, numbers, dots, dashes or underscores'), { status: 400 });
    if (String(input.password ?? '').length < 8) throw Object.assign(new Error('Passwords need at least 8 characters'), { status: 400 });
    const exists = this.db.prepare('SELECT 1 FROM users WHERE username = ?').get(username);
    if (exists) throw Object.assign(new Error('That username is taken'), { status: 409 });
    return username;
  }

  createUser(input: { username: string; name?: string; email?: string; password: string; admin?: boolean }): UserRow {
    const username = this.checkAccount(input);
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
    return this.user(id);
  }

  private user(id: string): UserRow {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as UserRow;
  }

  /** Someone with a name and nothing else. An empty password hash never matches, so nobody can sign in as them. */
  createGuest(name: unknown): UserRow {
    if (!bareName(name)) throw Object.assign(new Error('Write your name first'), { status: 400 });
    // Guests who left nothing behind and can't come back.
    this.db
      .prepare(
        `DELETE FROM users WHERE guest = 1 AND id NOT IN (SELECT user_id FROM members) AND id NOT IN (SELECT user_id FROM comments)
           AND id NOT IN (SELECT user_id FROM chat) AND id NOT IN (SELECT user_id FROM sessions WHERE expires_at > ?)`,
      )
      .run(Date.now());
    const id = newId(9);
    this.db
      .prepare("INSERT INTO users (id, username, name, email, password_hash, is_admin, created_at, guest) VALUES (?, ?, ?, '', '', 0, ?, 1)")
      .run(id, `guest-${newId(12)}`, guestName(name), Date.now());
    return this.user(id);
  }

  /** Gives a guest a username and password. Everything they wrote stays theirs. */
  becomeAccount(guest: UserRow, input: { username?: unknown; password?: unknown }): UserRow {
    if (!guest.guest) throw Object.assign(new Error('This is an account already'), { status: 400 });
    const username = this.checkAccount(input);
    this.db
      .prepare('UPDATE users SET username = ?, name = ?, password_hash = ?, guest = 0 WHERE id = ?')
      .run(username, bareName(guest.name) || username, hashPassword(String(input.password)), guest.id);
    // From here on they are a member like any other, whatever happens to the link.
    this.db.prepare('UPDATE members SET link = NULL WHERE user_id = ?').run(guest.id);
    this.db.prepare('DELETE FROM device_links WHERE user_id = ?').run(guest.id);
    return this.user(guest.id);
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

  /** Always a new session id, and the one the browser had before is over. */
  startSession(req: Request, res: Response, user: UserRow) {
    const before = parseCookies(req.headers.cookie)[COOKIE];
    if (before) this.db.prepare('DELETE FROM sessions WHERE id = ?').run(before);
    const id = newId(32);
    const now = Date.now();
    this.db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(id, user.id, now, now + lasts(user));
    this.sendCookie(res, id, user);
  }

  private sendCookie(res: Response, id: string, user: UserRow) {
    res.cookie(COOKIE, id, { httpOnly: true, sameSite: 'lax', secure: this.config.secureCookies, maxAge: lasts(user), path: '/' });
  }

  /** Someone who comes back stays signed in. It is written once in a while, not with every request. */
  private renew(req: Request, res: Response, user: UserRow) {
    const id = parseCookies(req.headers.cookie)[COOKIE];
    if (!id || this.config.singleUser) return;
    const now = Date.now();
    const { changes } = this.db
      .prepare('UPDATE sessions SET expires_at = ? WHERE id = ? AND expires_at BETWEEN ? AND ?')
      .run(now + lasts(user), id, now, now + lasts(user) - 7 * 86400_000);
    if (changes) this.sendCookie(res, id, user);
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
    if (!row || row.s_exp < Date.now() || (row.guest && !this.guestsAllowed())) return undefined;
    const { s_exp: _exp, ...user } = row;
    return user as UserRow;
  }

  /** In single-user mode everything runs as one local admin account. */
  singleUser(): UserRow {
    let u = this.db.prepare('SELECT * FROM users ORDER BY created_at LIMIT 1').get() as unknown as UserRow | undefined;
    if (!u) u = this.createUser({ username: 'me', name: 'Me', password: newId(24), admin: true });
    return u;
  }

  middleware = (req: Request, res: Response, next: NextFunction) => {
    req.user = this.userFromCookie(req.headers.cookie);
    if (req.user && req.path === '/api/me') this.renew(req, res, req.user);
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
  return {
    id: u.id,
    username: u.username,
    name: u.name,
    email: u.email,
    isAdmin: !!u.is_admin,
    guest: !!u.guest,
    githubLogin: u.github_login,
    hasGithubToken: !!u.github_token,
  };
}
