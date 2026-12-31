import express, { type Express, type NextFunction, type Request, type Response, type Router } from 'express';
import { publicUser, requireAdmin, requireUser, type Auth } from './auth.js';
import type { Config } from './config.js';
import type { DB, Role, UserRow } from './db.js';
import { Devices } from './devices.js';
import { colorFor, colorIn } from './colors.js';
import { Limiter, newId } from './security.js';
import { HttpError, type Workspace } from './service.js';
import { bareName } from '../../shared/people.js';

/** Who is in a project and how they got there: links, guests, requests for more access, and a new owner. */

type Handler = (req: Request, res: Response) => Promise<unknown> | unknown;
type Wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => void;

const RANK: Record<Role, number> = { viewer: 0, reviewer: 1, editor: 2, owner: 3 };
const MAX_GUESTS = 200;

interface LinkRow {
  token: string;
  project_id: string;
  role: Role;
  guests: number;
}

/** Everything a guest may ask for outside a project. What is not here needs an account. */
const GUEST_MAY = [
  /^GET \/(status|me|projects|waiting)$/,
  /^PATCH \/me$/,
  /^POST \/(me\/account|me\/device|login|logout|signup)$/,
  /^(GET|POST) \/same\/[^/]+$/,
  /^(GET|POST) \/join\/[^/]+(\/guest)?$/,
  /^(POST|DELETE) \/waiting(\/|$)/,
];
/** What a guest may change in a project, where their role lets them. */
const GUEST_MAY_IN_PROJECT = [
  /^(POST|PATCH|DELETE) \/comments(\/|$)/,
  /^POST \/(chat|compile|compile\/stop|search|replace|trash|access-request|notes|paragraph|finished)$/,
  /^PUT \/(tags|archive)$/,
  /^DELETE \/access-request$/,
];

/** What a guest may change as well where their role is editor: the files, the references and which file is the main one. */
export const GUEST_EDITOR_MAY_IN_PROJECT = [
  /^(POST|DELETE) \/files$/,
  /^PUT \/upload$/,
  /^POST \/rename$/,
  /^POST \/refs\/(add|fix|lookup)$/,
  // Only the main file. The route turns down every other setting.
  /^PATCH \/$/,
];

const NEEDS_ACCOUNT = 'This needs an account on this server. A guest can work on the paper, and only as far as the link allows.';
const needsAccount = (res: Response) => void res.status(403).json({ error: NEEDS_ACCOUNT });
/** A guest who edits may choose the main file. The other settings of a project are for people with an account. */
export function onlyMainFile(patch: object) {
  if (Object.keys(patch).some((k) => k !== 'mainFile')) throw new HttpError(403, NEEDS_ACCOUNT);
}

export function requireAccount(req: Request, res: Response, next: NextFunction) {
  if (req.user?.guest) needsAccount(res);
  else next();
}

/** Stops guests at everything that is not on the lists above, so a new address is closed to them until someone opens it. */
export function guestGate(roleIn: (projectId: string, userId: string) => Role | null) {
  const talk = new Limiter(40, 60_000, 'That was a lot of messages. Wait a minute and try again.');
  // In kilobytes, for all guests of a project together.
  const pour = new Limiter(
    300 * 1024,
    24 * 60 * 60_000,
    'Guests have added 300 MB to this project today, which is the most it takes. Go on tomorrow, or ask the owner to add the file.',
  );
  const change = new Limiter(300, 60_000, 'That was a lot of changes. Wait a minute and try again.');
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user?.guest) return next();
    const inProject = /^\/projects\/([^/]+)(\/.*)?$/.exec(req.path);
    if (!inProject) return GUEST_MAY.some((r) => r.test(`${req.method} ${req.path}`)) ? next() : needsAccount(res);
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    const what = `${req.method} ${inProject[2] ?? '/'}`;
    if (!GUEST_MAY_IN_PROJECT.some((r) => r.test(what))) {
      const edits = GUEST_EDITOR_MAY_IN_PROJECT.some((r) => r.test(what)) && roleIn(inProject[1], req.user.id) === 'editor';
      if (!edits) return needsAccount(res);
      change.hit(req.user.id);
      // A sender who doesn't say how much is coming counts as one who brings much.
      if (req.method !== 'DELETE') pour.hit(inProject[1], Math.ceil(Number(req.headers['content-length'] ?? 50 * 1024 * 1024) / 1024));
    }
    if (/^(POST|PATCH) \/(comments|chat|notes|finished)/.test(what)) talk.hit(req.user.id);
    next();
  };
}

const inviteRole = (v: unknown = 'editor'): Role => {
  if (v === 'viewer' || v === 'reviewer' || v === 'editor') return v;
  throw new HttpError(400, 'Choose what they may do: viewer, reviewer or editor');
};
const text = (v: unknown, what: string): string => {
  if (typeof v !== 'string') throw new HttpError(400, `Missing ${what}`);
  return v;
};

export class People {
  /** New accounts and new guests, by address. */
  readonly newcomers = new Limiter(30, 10 * 60_000);
  private devices: Devices;
  private asks = new Limiter(5, 60 * 60_000, 'You have asked a few times already. Give them an hour.');

  constructor(
    private config: Config,
    private db: DB,
    private core: Workspace,
    private auth: Auth,
  ) {
    this.devices = new Devices(db, core, (userId) => core.docs.reconnect(userId));
    // Whoever turns this on trusts everybody who can write in a document, and nobody knows who a guest is.
    if (config.sandbox === 'off') db.exec("UPDATE members SET role = 'reviewer' WHERE role = 'editor' AND user_id IN (SELECT id FROM users WHERE guest = 1)");
    if (config.shellEscape) db.exec("UPDATE members SET role = 'viewer' WHERE role != 'viewer' AND user_id IN (SELECT id FROM users WHERE guest = 1)");
  }

  /** The people in a project. A username is half of a sign-in, so guests don't get to see any. */
  members(projectId: string, viewer: UserRow) {
    const rows = this.db
      .prepare(
        "SELECT u.id, u.username, u.name, u.guest, m.role FROM members m JOIN users u ON u.id = m.user_id WHERE m.project_id = ? ORDER BY m.role = 'owner' DESC, u.name",
      )
      .all(projectId) as { id: string; username: string; name: string; guest: number; role: Role }[];
    return rows.map((m) => ({ ...m, username: viewer.guest || m.guest ? '' : m.username, guest: !!m.guest, color: colorIn(this.db, projectId, m.id) }));
  }

  // ---------------------------------------------------------------- roles
  /** Changes what someone may do, in the files they have open too. */
  private setRole(projectId: string, userId: string, role: Role) {
    this.db.prepare('UPDATE members SET role = ? WHERE project_id = ? AND user_id = ?').run(role, projectId, userId);
    // Someone who can't decide on suggestions any more doesn't have to be told about them.
    if (RANK[role] < RANK.editor) this.core.waiting.drop("project_id = ? AND user_id = ? AND kind = 'suggestion'", projectId, userId);
    this.core.docs.setRole(projectId, userId, role);
    this.core.events.emit(projectId, { type: 'members' });
    this.core.events.tell(userId, { type: 'settings' }, projectId);
  }

  /** Ends someone's access, and closes what they have open. */
  leave(projectId: string, userId: string) {
    this.db.prepare('DELETE FROM members WHERE project_id = ? AND user_id = ?').run(projectId, userId);
    this.db.prepare('DELETE FROM access_requests WHERE project_id = ? AND user_id = ?').run(projectId, userId);
    this.core.waiting.left(projectId, userId);
    this.core.docs.setRole(projectId, userId, null);
    this.core.events.kick(projectId, userId);
    this.core.events.emit(projectId, { type: 'members' });
  }

  /** Closes everything someone has open anywhere, for when their account goes. */
  disconnect(userId: string) {
    for (const { project_id: p } of this.db.prepare('SELECT project_id FROM members WHERE user_id = ?').all(userId) as { project_id: string }[]) {
      this.core.docs.setRole(p, userId, null);
      this.core.events.kick(p, userId);
    }
  }

  private checkGuestRole(role: Role) {
    if (role === 'owner') throw new HttpError(400, 'A guest can not own a project. They need an account first.');
    if (role !== 'viewer' && this.config.shellEscape) throw new HttpError(400, 'Documents can run programs on this server, so guests can only view.');
    if (role === 'editor' && this.config.sandbox === 'off')
      throw new HttpError(400, 'Documents are compiled without a sandbox on this server, so guests can view or suggest. To edit, they need an account.');
  }

  private guestMay(role: Role): boolean {
    try {
      return (this.checkGuestRole(role), true);
    } catch {
      return false;
    }
  }

  // ---------------------------------------------------------------- links
  private link(token: unknown): LinkRow {
    const l = this.db.prepare('SELECT * FROM share_links WHERE token = ?').get(String(token)) as unknown as LinkRow | undefined;
    if (!l) throw new HttpError(404, 'This invite link is no longer valid. Ask for a new one.');
    return l;
  }

  private takesGuests(l: LinkRow): boolean {
    return !!l.guests && this.auth.guestsAllowed() && this.guestMay(l.role);
  }

  private checkGuestLink(role: Role) {
    if (!this.auth.guestsAllowed()) throw new HttpError(400, 'Links without an account are turned off on this server');
    this.checkGuestRole(role);
  }

  /** The guests who came through a link go when it goes. */
  private endGuests(l: { token: string; project_id: string }) {
    const guests = this.db
      .prepare('SELECT m.user_id FROM members m JOIN users u ON u.id = m.user_id WHERE m.project_id = ? AND m.link = ? AND u.guest = 1')
      .all(l.project_id, l.token) as { user_id: string }[];
    for (const g of guests) this.leave(l.project_id, g.user_id);
  }

  private join(l: LinkRow, user: UserRow) {
    const now = this.core.role(l.project_id, user.id);
    const via = user.guest ? l.token : null;
    if (!now) {
      if (user.guest) {
        const { n } = this.db
          .prepare('SELECT COUNT(*) AS n FROM members m JOIN users u ON u.id = m.user_id WHERE m.project_id = ? AND u.guest = 1')
          .get(l.project_id) as { n: number };
        if (n >= MAX_GUESTS) throw new HttpError(409, `This project has ${MAX_GUESTS} guests, which is the most it takes. Ask the owner to remove some.`);
      }
      this.db.prepare('INSERT INTO members (project_id, user_id, role, link) VALUES (?, ?, ?, ?)').run(l.project_id, user.id, l.role, via);
      this.core.events.emit(l.project_id, { type: 'members' });
    } else if (now !== 'owner' && RANK[l.role] > RANK[now]) {
      this.db.prepare('UPDATE members SET link = ? WHERE project_id = ? AND user_id = ?').run(via, l.project_id, user.id);
      this.setRole(l.project_id, user.id, l.role);
      this.requestDone(l.project_id, user.id);
    }
    return { id: l.project_id };
  }

  // ---------------------------------------------------------------- asking for more
  request(projectId: string, userId: string): Role | null {
    const r = this.db.prepare('SELECT role FROM access_requests WHERE project_id = ? AND user_id = ?').get(projectId, userId) as { role: Role } | undefined;
    return r?.role ?? null;
  }

  private requestDone(projectId: string, userId: string) {
    this.db.prepare('DELETE FROM access_requests WHERE project_id = ? AND user_id = ?').run(projectId, userId);
    this.core.waiting.drop("project_id = ? AND who = ? AND kind = 'access'", projectId, userId);
    this.core.events.tell(userId, { type: 'settings' }, projectId);
    this.core.events.emit(projectId, { type: 'members' });
  }

  private requests(projectId: string) {
    const rows = this.db
      .prepare(
        'SELECT u.id, u.name, r.role, r.created_at AS at FROM access_requests r JOIN users u ON u.id = r.user_id WHERE r.project_id = ? ORDER BY r.created_at',
      )
      .all(projectId) as { id: string; name: string; role: Role; at: number }[];
    return rows.map((r) => ({ ...r, color: colorFor(r.id) }));
  }

  private handOver(projectId: string, from: UserRow, to: string) {
    const role = this.core.role(projectId, to);
    if (!role) throw new HttpError(404, 'That person is not in the project. Add them first.');
    if (role === 'owner') throw new HttpError(400, 'You are the owner already');
    if (this.core.user(to)!.guest) throw new HttpError(400, 'A guest can not own a project. They need an account first.');
    this.db.exec('BEGIN');
    try {
      this.db.prepare('UPDATE projects SET owner_id = ? WHERE id = ?').run(to, projectId);
      const set = this.db.prepare('UPDATE members SET role = ? WHERE project_id = ? AND user_id = ?');
      set.run('owner', projectId, to);
      set.run('editor', projectId, from.id);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    // The new owner has everything they may have asked for, and answers the others from now on.
    this.requestDone(projectId, to);
    this.setRole(projectId, to, 'owner');
    this.setRole(projectId, from.id, 'editor');
    this.core.waiting.drop("project_id = ? AND user_id = ? AND kind = 'access'", projectId, from.id);
    for (const r of this.requests(projectId)) this.core.waiting.add(to, projectId, 'access', r.id, { role: r.role });
    this.core.waiting.add(to, projectId, 'owner', from.id);
    this.core.events.emit(projectId, { type: 'settings' });
  }

  // ---------------------------------------------------------------- addresses
  routes(app: Express, h: Wrap) {
    const { db, core, auth } = this;
    const json = express.json({ limit: '100kb' });

    app.get(
      '/api/join/:token',
      h((req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const l = this.link(req.params.token);
        if (!this.takesGuests(l)) return { guests: false };
        const p = core.project(l.project_id);
        return { guests: true, project: p.name, by: core.user(p.owner_id)!.name, role: l.role };
      }),
    );

    app.post(
      '/api/join/:token',
      requireUser,
      h((req) => {
        const l = this.link(req.params.token);
        if (req.user!.guest && !this.takesGuests(l)) throw new HttpError(403, 'This link needs an account on this server');
        return this.join(l, req.user!);
      }),
    );

    app.post(
      '/api/join/:token/guest',
      json,
      h((req, res) => {
        const l = this.link(req.params.token);
        if (!this.takesGuests(l)) throw new HttpError(403, 'This link needs an account on this server');
        if (req.user) throw new HttpError(409, 'You are signed in already. Open the link again.');
        this.newcomers.hit(req.ip ?? '');
        const guest = auth.createGuest(req.body?.name);
        const joined = this.join(l, guest);
        auth.startSession(req, res, guest);
        return joined;
      }),
    );

    // ---------------- the same guest on another device
    app.post(
      '/api/me/device',
      requireUser,
      h((req) => this.devices.make(req.user!)),
    );
    const noGuests = () => {
      if (!auth.guestsAllowed()) throw new HttpError(403, 'This server lets in only people with an account');
    };
    // Mail programs open links to show what is behind them, so looking doesn't use one up.
    app.get(
      '/api/same/:token',
      h((req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        noGuests();
        return { name: bareName(this.devices.whose(String(req.params.token)).name) };
      }),
    );
    app.post(
      '/api/same/:token',
      json,
      h((req, res) => {
        noGuests();
        this.newcomers.hit(req.ip ?? '');
        const user = this.devices.use(String(req.params.token), req.user, req.body?.join === true);
        auth.startSession(req, res, user);
        return { project: this.devices.only(user.id) };
      }),
    );

    app.post(
      '/api/me/account',
      requireUser,
      json,
      h((req, res) => {
        if (req.user!.guest && !auth.signupAllowed()) throw new HttpError(403, 'Sign-up is closed on this server. Ask its admin to give you an account.');
        this.newcomers.hit(req.ip ?? '');
        const user = auth.becomeAccount(req.user!, req.body ?? {});
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
        auth.startSession(req, res, user);
        this.renamed(user.id);
        return { user: publicUser(user) };
      }),
    );

    app.post(
      '/api/admin/users/:id/account',
      requireUser,
      requireAdmin,
      json,
      h((req) => {
        const guest = core.user(String(req.params.id));
        if (!guest) throw new HttpError(404, 'There is no such person');
        const user = auth.becomeAccount(guest, req.body ?? {});
        this.renamed(user.id);
        return publicUser(user);
      }),
    );

    // ---------------- what waits
    app.get(
      '/api/waiting',
      requireUser,
      h((req) => core.waiting.list(req.user!.id)),
    );
    app.post(
      '/api/waiting/seen',
      requireUser,
      h((req) => (core.waiting.allSeen(req.user!.id), core.waiting.list(req.user!.id))),
    );
    app.post(
      '/api/waiting/:id/open',
      requireUser,
      h((req) => (core.waiting.opened(req.user!.id, String(req.params.id)), { ok: true })),
    );
    app.delete(
      '/api/waiting/:id',
      requireUser,
      h((req) => (core.waiting.drop('user_id = ? AND id = ?', req.user!.id, String(req.params.id)), { ok: true })),
    );
  }

  /** Cursors and the list of who is here take the new name when they connect again. */
  private renamed(userId: string) {
    this.core.docs.reconnect(userId);
    for (const { project_id: p } of this.db.prepare('SELECT project_id FROM members WHERE user_id = ?').all(userId) as { project_id: string }[]) {
      this.core.events.kick(p, userId, 1012, 'Connect again');
      this.core.events.emit(p, { type: 'members' });
    }
  }

  /** The addresses under /api/projects/:id. */
  projectRoutes(P: Router, h: Wrap) {
    const { db, core } = this;
    const json = express.json({ limit: '100kb' });
    const pid = (req: Request) => String(req.params.id);
    const read = (req: Request) => core.require(pid(req), req.user!, 'read');
    const own = (req: Request) => core.require(pid(req), req.user!, 'own');
    const members = (req: Request) => this.members(pid(req), req.user!);
    /** Someone in the project other than its owner. */
    const other = (req: Request, refusal: string) => {
      const id = String(req.params.userId);
      const role = core.role(pid(req), id);
      if (!role || role === 'owner') throw new HttpError(400, refusal);
      return core.user(id)!;
    };

    P.get(
      '/members',
      h((req) => (read(req), members(req))),
    );
    P.post(
      '/members',
      json,
      h((req) => {
        own(req);
        const role = inviteRole(req.body?.role);
        const user = db.prepare('SELECT * FROM users WHERE username = ? AND guest = 0').get(text(req.body?.username, 'username').trim()) as UserRow | undefined;
        if (!user) throw new HttpError(404, 'No account has that username on this server');
        if (core.role(pid(req), user.id)) throw new HttpError(409, 'That person is already in the project');
        db.prepare('INSERT INTO members (project_id, user_id, role) VALUES (?, ?, ?)').run(pid(req), user.id, role);
        core.events.emit(pid(req), { type: 'members' });
        core.waiting.add(user.id, pid(req), 'added', req.user!.id, { role });
        return members(req);
      }),
    );
    P.patch(
      '/members/:userId',
      json,
      h((req) => {
        own(req);
        const role = inviteRole(req.body?.role);
        const user = other(req, 'Cannot change that member');
        if (user.guest) this.checkGuestRole(role);
        this.setRole(pid(req), user.id, role);
        const asked = this.request(pid(req), user.id);
        if (asked && RANK[role] >= RANK[asked]) this.requestDone(pid(req), user.id);
        return members(req);
      }),
    );
    P.post(
      '/members/:userId/merge',
      json,
      h((req) => {
        own(req);
        this.devices.mergeIn(pid(req), String(req.params.userId), text(req.body?.into, 'into'));
        return members(req);
      }),
    );
    P.delete(
      '/members/:userId',
      h((req) => {
        own(req);
        this.leave(pid(req), other(req, 'Cannot remove that member').id);
        return members(req);
      }),
    );

    // ---------------- links
    P.get(
      '/share-links',
      h((req) => {
        own(req);
        const rows = db.prepare('SELECT token, role, guests, created_at AS createdAt FROM share_links WHERE project_id = ?').all(pid(req)) as {
          guests: number;
        }[];
        return rows.map((r) => ({ ...r, guests: !!r.guests }));
      }),
    );
    P.post(
      '/share-links',
      json,
      h((req) => {
        own(req);
        const role = inviteRole(req.body?.role);
        const guests = req.body?.guests === true;
        if (guests) this.checkGuestLink(role);
        for (const l of db.prepare('SELECT * FROM share_links WHERE project_id = ? AND role = ?').all(pid(req), role) as unknown as LinkRow[])
          this.endGuests(l);
        db.prepare('DELETE FROM share_links WHERE project_id = ? AND role = ?').run(pid(req), role);
        const token = newId(18);
        db.prepare('INSERT INTO share_links (token, project_id, role, created_at, guests) VALUES (?, ?, ?, ?, ?)').run(
          token,
          pid(req),
          role,
          Date.now(),
          guests ? 1 : 0,
        );
        return { token, role, guests };
      }),
    );
    /** The link, if it is one of this project's. */
    const mine = (req: Request) => {
      own(req);
      const l = this.link(req.params.token);
      if (l.project_id !== pid(req)) throw new HttpError(404, 'This project has no such link');
      return l;
    };
    P.patch(
      '/share-links/:token',
      json,
      h((req) => {
        const l = mine(req);
        const guests = req.body?.guests === true;
        if (guests) this.checkGuestLink(l.role);
        db.prepare('UPDATE share_links SET guests = ? WHERE token = ?').run(guests ? 1 : 0, l.token);
        if (!guests) this.endGuests(l);
        return { token: l.token, role: l.role, guests };
      }),
    );
    P.delete(
      '/share-links/:token',
      h((req) => {
        const l = mine(req);
        db.prepare('DELETE FROM share_links WHERE token = ?').run(l.token);
        this.endGuests(l);
        return { ok: true };
      }),
    );

    // ---------------- asking for more access, and a new owner
    P.post(
      '/access-request',
      json,
      h((req) => {
        const { project, role } = read(req);
        const want = req.body?.role;
        if (want !== 'reviewer' && want !== 'editor') throw new HttpError(400, 'Ask to suggest or to edit');
        if (RANK[want as Role] <= RANK[role]) throw new HttpError(400, 'You can do that already');
        if (req.user!.guest) this.checkGuestRole(want);
        this.asks.hit(`${project.id} ${req.user!.id}`);
        db.prepare(
          'INSERT INTO access_requests (project_id, user_id, role, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET role = excluded.role, created_at = excluded.created_at',
        ).run(project.id, req.user!.id, want, Date.now());
        core.waiting.add(project.owner_id, project.id, 'access', req.user!.id, { role: want });
        core.events.emit(project.id, { type: 'members' });
        return { role: want };
      }),
    );
    P.delete(
      '/access-request',
      h((req) => (read(req), this.requestDone(pid(req), req.user!.id), { role: null })),
    );
    P.get(
      '/access-requests',
      h((req) => (own(req), this.requests(pid(req)))),
    );
    P.post(
      '/access-requests/:userId',
      json,
      h((req) => {
        own(req);
        const who = String(req.params.userId);
        const want = this.request(pid(req), who);
        if (!want) throw new HttpError(404, 'That request is gone. Someone answered it, or it was taken back.');
        const user = other(req, 'Cannot change that member');
        const yes = req.body?.accept === true;
        if (yes) {
          if (user.guest) this.checkGuestRole(want);
          this.setRole(pid(req), who, want);
        }
        this.requestDone(pid(req), who);
        core.waiting.add(who, pid(req), 'answer', req.user!.id, yes ? { role: want } : {});
        return { requests: this.requests(pid(req)), members: members(req) };
      }),
    );
    P.post(
      '/owner',
      json,
      h((req) => {
        own(req);
        this.handOver(pid(req), req.user!, text(req.body?.userId, 'userId'));
        return members(req);
      }),
    );

    P.put(
      '/archive',
      json,
      h((req) => {
        read(req);
        const archived = req.body?.archived === true;
        if (archived) db.prepare('INSERT OR IGNORE INTO archived (user_id, project_id) VALUES (?, ?)').run(req.user!.id, pid(req));
        else db.prepare('DELETE FROM archived WHERE user_id = ? AND project_id = ?').run(req.user!.id, pid(req));
        return { archived };
      }),
    );
  }
}
