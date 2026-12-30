import type { DB } from './db.js';
import type { EventHub } from './events.js';
import type { Waiting } from './waiting.js';
import type { Decided, DeletedComment, Outcome } from '../../shared/outcome.js';
import { readable } from '../../shared/people.js';
import type { Change } from '../../shared/tracking.js';

/** Remembers what became of comments and suggestions, for the people who left them. */
export class Outcomes {
  constructor(
    private db: DB,
    private waiting: Waiting,
    private events: EventHub,
  ) {}

  private known(userId: string) {
    return !!this.db.prepare('SELECT 1 FROM users WHERE id = ?').get(userId);
  }

  /** Somebody decided on suggestions. `back` are ids that are there again, as after an undo. */
  decided(projectId: string, file: string, by: string, list: { change: Change; accepted: boolean }[], back: Set<string>) {
    const again = back.size
      ? (this.db.prepare('SELECT id, user_id, who, accepted FROM decided WHERE project_id = ? AND at > ?').all(projectId, Date.now() - 86400_000) as any[])
      : [];
    let news = false;
    for (const d of again)
      if (d.id.split(',').some((id: string) => back.has(id))) {
        this.db.prepare('DELETE FROM decided WHERE project_id = ? AND id = ?').run(projectId, d.id);
        this.waiting.less(d.user_id, projectId, d.accepted ? 'accepted' : 'rejected', d.who);
        news = true;
      }
    for (const { change: c, accepted } of list) {
      // Taking back one's own is no decision. The author can also be somebody whose account is gone.
      if (c.user === by || !this.known(c.user) || !this.known(by)) continue;
      const cut = (s: string) => s.slice(0, 500);
      this.db
        .prepare('INSERT OR REPLACE INTO decided (project_id, id, user_id, who, file, inserted, deleted, accepted, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(projectId, c.ids.join(), c.user, by, file, cut(c.inserted), cut(c.deleted), accepted ? 1 : 0, Date.now());
      const text = c.inserted && c.deleted ? `${cut(c.deleted)} → ${cut(c.inserted)}` : cut(c.inserted || c.deleted);
      this.waiting.more(c.user, projectId, accepted ? 'accepted' : 'rejected', by, { text });
      news = true;
    }
    if (news) this.events.emit(projectId, { type: 'comments' });
  }

  /** Closes a thread or opens it again, and tells the person who started it. */
  resolve(projectId: string, threadId: string, by: string, on: boolean) {
    const root = this.db
      .prepare('SELECT user_id AS user, body, file, resolved, resolved_by AS closer FROM comments WHERE project_id = ? AND id = ?')
      .get(projectId, threadId) as { user: string; body: string; file: string; resolved: number; closer: string | null } | undefined;
    this.db
      .prepare('UPDATE comments SET resolved = ?, resolved_at = ?, resolved_by = ? WHERE project_id = ? AND thread_id = ? AND resolved != ?')
      .run(on ? 1 : 0, on ? Date.now() : null, on ? by : null, projectId, threadId, on ? 1 : 0);
    if (root && !!root.resolved !== on) {
      if (on) this.waiting.more(root.user, projectId, 'resolved', by, { text: root.body, thread: threadId });
      else if (root.closer) this.waiting.less(root.user, projectId, 'resolved', root.closer);
      if (!on)
        for (const id of this.believers(projectId, by, root.closer))
          this.waiting.reopened(id, projectId, by, { id: threadId, file: root.file || null, text: root.body });
    }
    // An answer that whoever asked hasn't seen is still news to them. For everyone else the thread is done with.
    if (on)
      this.waiting.drop(
        "project_id = ? AND thread_id = ? AND kind != 'resolved' AND NOT (kind = 'reply' AND seen = 0 AND user_id = ? AND user_id != ?)",
        projectId,
        threadId,
        root?.user ?? '',
        by,
      );
    this.events.emit(projectId, { type: 'comments' });
  }

  /** Who thinks that a thread is dealt with and has to hear that `by` opened it again. */
  private believers(projectId: string, by: string, closer: string | null): string[] {
    if (closer === by) return [];
    const { owner_id: owner } = this.db.prepare('SELECT owner_id FROM projects WHERE id = ?').get(projectId) as { owner_id: string };
    return [...new Set([closer ?? owner, owner])].filter((id) => id !== by);
  }

  /** An answer in a resolved thread says that it is not dealt with, so it opens it. Answers who has to hear of that. */
  answered(projectId: string, threadId: string, by: string): string[] {
    const root = this.db
      .prepare('SELECT user_id AS user, resolved_by AS closer FROM comments WHERE project_id = ? AND id = ? AND resolved = 1')
      .get(projectId, threadId) as { user: string; closer: string | null } | undefined;
    if (!root) return [];
    this.db.prepare('UPDATE comments SET resolved = 0, resolved_at = NULL, resolved_by = NULL WHERE project_id = ? AND thread_id = ?').run(projectId, threadId);
    if (root.closer) this.waiting.less(root.user, projectId, 'resolved', root.closer);
    return this.believers(projectId, by, root.closer);
  }

  /** Whoever wrote a comment hears that somebody else deleted it. Of several in one thread the first one stands for all. */
  deleting(projectId: string, id: string, by: string) {
    const gone = this.db
      .prepare(
        'SELECT id, user_id AS user, body, quote FROM comments WHERE project_id = ? AND (id = ? OR thread_id = ?) AND author IS NULL ORDER BY created_at, rowid',
      )
      .all(projectId, id, id) as { id: string; user: string; body: string; quote: string }[];
    const add = this.db.prepare('INSERT OR REPLACE INTO deleted_comments (id, project_id, user_id, who, body, quote, at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const told = new Set([by]);
    for (const c of gone) {
      if (told.has(c.user)) continue;
      told.add(c.user);
      add.run(c.id, projectId, c.user, by, c.body.slice(0, 500), c.quote, Date.now());
    }
  }

  /** What happened to one person's notes since they last said they had read the paper. */
  of(projectId: string, userId: string): Outcome {
    const since =
      (this.db.prepare('SELECT at FROM finished WHERE project_id = ? AND user_id = ?').get(projectId, userId) as { at: number } | undefined)?.at ?? null;
    const threads = this.db
      .prepare(
        `SELECT r.resolved, (SELECT MAX(c.created_at) FROM comments c WHERE c.project_id = r.project_id AND c.thread_id = r.id AND c.user_id != r.user_id) AS answer
         FROM comments r WHERE r.project_id = ? AND r.user_id = ? AND r.id = r.thread_id AND r.author IS NULL AND r.closing IS NULL
           AND (r.resolved = 0 OR (r.resolved_by IS NOT r.user_id AND coalesce(r.resolved_at, 0) >= ?))`,
      )
      .all(projectId, userId, since ?? 0) as { resolved: number; answer: number | null }[];
    const decided = this.db
      .prepare(
        `SELECT d.id, d.file, d.inserted, d.deleted, d.accepted, u.name AS "by", d.at FROM decided d JOIN users u ON u.id = d.who
         WHERE d.project_id = ? AND d.user_id = ? AND d.at >= ? ORDER BY d.at DESC, d.rowid DESC LIMIT 200`,
      )
      .all(projectId, userId, since ?? 0) as unknown as Decided[];
    const deleted = this.db
      .prepare(
        `SELECT d.id, d.body, d.quote, u.name AS "by", d.at FROM deleted_comments d JOIN users u ON u.id = d.who
         WHERE d.project_id = ? AND d.user_id = ? AND d.at >= ? ORDER BY d.at DESC, d.rowid DESC LIMIT 200`,
      )
      .all(projectId, userId, since ?? 0) as unknown as DeletedComment[];
    const names = this.waiting.names(deleted.map((d) => d.body));
    const accepted = decided.filter((d) => d.accepted).length;
    return {
      since,
      comments: {
        total: threads.length,
        resolved: threads.filter((t) => t.resolved).length,
        answered: threads.filter((t) => !t.resolved && t.answer !== null && t.answer >= (since ?? 0)).length,
      },
      suggestions: { accepted, rejected: decided.length - accepted },
      decided: decided.map((d) => ({ ...d, accepted: !!d.accepted })),
      deleted: deleted.map((d) => ({ ...d, body: readable(d.body, (id) => names[id]) })),
    };
  }
}
