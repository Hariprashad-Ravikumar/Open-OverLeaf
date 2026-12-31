import crypto from 'node:crypto';
import type { Role, DB, UserRow } from './db.js';
import { newId } from './security.js';
import { HttpError, type Workspace } from './service.js';
import { bareName } from '../../shared/people.js';
import { reassign } from '../../shared/reassign.js';

/** A guest has no password to sign in with elsewhere. A link of their own takes them to another device. */

const DAY = 86400_000;
const hash = (token: string) => crypto.createHash('sha256').update(token).digest('hex');
const RANK: Record<Role, number> = { viewer: 0, reviewer: 1, editor: 2, owner: 3 };

export class Devices {
  constructor(
    private db: DB,
    private core: Workspace,
    /** Makes someone's open windows connect again. */
    private again: (userId: string) => void,
  ) {}

  /** Makes a link that works once and for a day. Only its hash is kept. */
  make(user: UserRow): { token: string; until: number } {
    if (!user.guest) throw new HttpError(400, 'You have an account. Sign in with it on the other device.');
    const token = newId(24);
    const until = Date.now() + DAY;
    this.db.prepare('DELETE FROM device_links WHERE user_id = ? OR until < ?').run(user.id, Date.now());
    this.db.prepare('INSERT INTO device_links (hash, user_id, until) VALUES (?, ?, ?)').run(hash(token), user.id, until);
    return { token, until };
  }

  /** Whom a link stands for. */
  whose(token: string): UserRow {
    const user = this.db
      .prepare('SELECT u.* FROM device_links d JOIN users u ON u.id = d.user_id WHERE d.hash = ? AND d.until >= ? AND u.guest = 1')
      .get(hash(token), Date.now()) as unknown as UserRow | undefined;
    if (!user) throw new HttpError(404, 'This link was used already, or it is more than a day old. Make a new one on the device where you gave your name.');
    return user;
  }

  /** Uses the link up. A guest who gave a name on this device as well becomes the same person, once they said so. */
  use(token: string, here: UserRow | undefined, join: boolean): UserRow {
    const user = this.whose(token);
    if (here && !here.guest) throw new HttpError(409, `You are signed in as ${here.name} in this browser. Sign out first, then open the link again.`);
    // Joining hands over everything they have here, so somebody else's link must not do it by itself.
    if (here && here.id !== user.id && !join)
      throw new HttpError(409, `You are ${bareName(here.name)} in this browser. Say first whether you are the same person.`);
    this.db.prepare('DELETE FROM device_links WHERE hash = ?').run(hash(token));
    if (here && here.id !== user.id) this.merge(here, user);
    return user;
  }

  /** The one project someone has, to open it at once. */
  only(userId: string): string | null {
    const all = this.projects(userId);
    return all.length === 1 ? all[0] : null;
  }

  private projects(userId: string): string[] {
    return (this.db.prepare('SELECT project_id AS id FROM members WHERE user_id = ?').all(userId) as { id: string }[]).map((r) => r.id);
  }

  /** For the owner of a project, where two guests of one name are the same person on two devices. */
  mergeIn(projectId: string, fromId: string, intoId: string) {
    const [from, into] = [fromId, intoId].map((x) => (this.core.role(projectId, x) ? this.core.user(x) : undefined));
    if (!from?.guest || !into?.guest || from.id === into.id || bareName(from.name) !== bareName(into.name))
      throw new HttpError(400, 'Only two guests with the same name can become one');
    // The second browser goes on as the first person, so it must not get into anything this owner has no say in.
    if ([from, into].some((u) => this.projects(u.id).length > 1))
      throw new HttpError(409, `${bareName(from.name)} is in another project too. Ask them to use the link under "Use another device as the same person".`);
    this.merge(from, into);
  }

  /** Everything that one guest left becomes the other's, and the browser of the first goes on as the other. */
  private merge(from: UserRow, to: UserRow) {
    const projects = this.projects(from.id);
    for (const p of projects)
      for (const { path } of this.core.docs.pendingChanges(p)) {
        const doc = this.core.docs.open(p, path).ydoc;
        doc.transact(() => reassign(doc, from.id, to), 'server');
      }
    this.db.exec('BEGIN');
    try {
      for (const p of projects) {
        const [a, b] = [this.core.role(p, from.id), this.core.role(p, to.id)];
        if (a && b && RANK[a] > RANK[b])
          this.db
            .prepare(
              'UPDATE members SET (role, link) = (SELECT role, link FROM members WHERE project_id = ? AND user_id = ?) WHERE project_id = ? AND user_id = ?',
            )
            .run(p, from.id, p, to.id);
        this.db
          .prepare('DELETE FROM finished WHERE project_id = ? AND user_id = ? AND at < (SELECT at FROM finished WHERE project_id = ? AND user_id = ?)')
          .run(p, to.id, p, from.id);
      }
      // Where both have a line for the same thing, the one of the person who stays is kept.
      for (const [table, column] of [
        ['members', 'user_id'],
        ['sessions', 'user_id'],
        ['comments', 'user_id'],
        ['comments', 'resolved_by'],
        ['chat', 'user_id'],
        ['decided', 'user_id'],
        ['decided', 'who'],
        ['deleted_comments', 'user_id'],
        ['deleted_comments', 'who'],
        ['finished', 'user_id'],
        ['waiting', 'user_id'],
        ['waiting', 'who'],
        ['visits', 'user_id'],
        ['archived', 'user_id'],
        ['project_tags', 'user_id'],
        ['access_requests', 'user_id'],
      ])
        this.db.prepare(`UPDATE OR IGNORE ${table} SET ${column} = ? WHERE ${column} = ?`).run(to.id, from.id);
      this.db.prepare('DELETE FROM waiting WHERE user_id = who').run();
      for (const table of ['comments', 'deleted_comments', 'chat', 'waiting', 'finished']) {
        const cell = table === 'waiting' ? 'text' : 'body';
        this.db.prepare(`UPDATE ${table} SET ${cell} = replace(${cell}, ?, ?) WHERE instr(${cell}, ?)`).run(`@[${from.id}]`, `@[${to.id}]`, `@[${from.id}]`);
      }
      this.db.prepare('DELETE FROM users WHERE id = ? AND guest = 1').run(from.id);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    this.again(from.id);
    for (const p of projects) {
      const role = this.core.role(p, to.id);
      if (role) this.core.docs.setRole(p, to.id, role);
      this.core.events.kick(p, from.id, 1012, 'Connect again');
      for (const type of ['members', 'comments', 'finished']) this.core.events.emit(p, { type });
    }
    this.core.events.tell(to.id, { type: 'waiting' });
  }
}
