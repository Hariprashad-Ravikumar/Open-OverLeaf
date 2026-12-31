import type { DB, Role } from './db.js';
import { colorIn } from './colors.js';
import type { EventHub } from './events.js';
import { newId } from './security.js';
import { mentionedIn, readable } from '../../shared/people.js';
import type { WaitingItem, WaitingKind } from '../../shared/waiting.js';

/** The list stays short: past this many, the oldest go. Requests for access go last. */
const KEEP = 100;

interface Row {
  id: string;
  user_id: string;
  project_id: string;
  project: string;
  kind: WaitingKind;
  who: string;
  who_name: string;
  file: string | null;
  thread_id: string | null;
  text: string;
  role: Role | null;
  count: number;
  at: number;
  seen: number;
  quote: string | null;
  mine: number;
}
interface News {
  file?: string | null;
  thread?: string;
  comment?: string;
  text?: string;
  role?: string;
  count?: number;
}

/** What waits for each person, across their projects. Things leave the list when somebody has dealt with them. */
export class Waiting {
  constructor(
    private db: DB,
    private events: EventHub,
  ) {}

  /** Puts something on someone's list. More of the same moves up instead of taking a second line. */
  add(userId: string, projectId: string, kind: WaitingKind, who: string, news: News = {}) {
    if (userId === who || !this.db.prepare('SELECT 1 FROM users WHERE id = ?').get(who)) return;
    const { file = null, thread = null, comment = null, text = '', role = null, count = 1 } = news;
    // Two people's suggestions are two things to decide on. A second reply in a thread is not a second thread.
    this.db
      .prepare(
        'DELETE FROM waiting WHERE user_id = ? AND project_id = ? AND kind = ? AND thread_id IS ? AND (thread_id IS NOT NULL OR (who = ? AND file IS ?))',
      )
      .run(userId, projectId, kind, thread, who, file);
    const id = newId(9);
    this.db
      .prepare(
        'INSERT INTO waiting (id, user_id, project_id, kind, who, file, thread_id, comment_id, text, role, count, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, userId, projectId, kind, who, file, thread, comment, text.slice(0, 1000), role, count, Date.now());
    this.db
      .prepare("DELETE FROM waiting WHERE user_id = ? AND id NOT IN (SELECT id FROM waiting WHERE user_id = ? ORDER BY kind = 'access' DESC, at DESC LIMIT ?)")
      .run(userId, userId, KEEP);
    this.events.tell(userId, { type: 'waiting', item: this.list(userId).items.find((i) => i.id === id) });
  }

  /** Counts one more of the same news. What the person has looked at doesn't count any longer. */
  more(
    userId: string,
    projectId: string,
    kind: 'commented' | 'resolved' | 'accepted' | 'rejected',
    who: string,
    one: { text: string; thread?: string; file?: string | null },
  ) {
    if (userId === who || !this.isMember(projectId, userId)) return;
    const before = this.db
      .prepare('DELETE FROM waiting WHERE user_id = ? AND project_id = ? AND kind = ? AND who = ? RETURNING seen, count')
      .all(userId, projectId, kind, who) as { seen: number; count: number }[];
    const count = 1 + before.reduce((n, w) => n + (w.seen ? 0 : w.count), 0);
    this.add(userId, projectId, kind, who, count === 1 ? { ...one, count } : { count });
  }

  /** One of them was taken back. */
  less(userId: string, projectId: string, kind: 'commented' | 'resolved' | 'accepted' | 'rejected', who: string) {
    const mine = 'user_id = ? AND project_id = ? AND kind = ? AND who = ?';
    this.db.prepare(`UPDATE waiting SET count = count - 1 WHERE ${mine}`).run(userId, projectId, kind, who);
    this.drop(`${mine} AND count < 1`, userId, projectId, kind, who);
    this.events.tell(userId, { type: 'waiting' });
  }

  /** Someone took a comment back. Only one that nobody has looked at yet was counted, and those are the last ones they left. */
  unsaid(projectId: string, who: string, at: number) {
    const later = this.db
      .prepare('SELECT COUNT(*) AS n FROM comments WHERE project_id = ? AND user_id = ? AND id = thread_id AND closing IS NULL AND created_at > ?')
      .get(projectId, who, at) as { n: number };
    const rows = this.db
      .prepare("SELECT user_id AS user, count FROM waiting WHERE project_id = ? AND kind = 'commented' AND who = ? AND thread_id IS NULL")
      .all(projectId, who) as { user: string; count: number }[];
    for (const { user, count } of rows) if (later.n < count) this.less(user, projectId, 'commented', who);
  }

  /** Newest first, without projects the person can't open any more. */
  list(userId: string): { items: WaitingItem[]; unseen: number } {
    const rows = this.db
      .prepare(
        `SELECT w.*, w.rowid, p.name AS project, u.name AS who_name, c.quote, c.user_id = w.user_id AND c.author IS NULL AS mine
         FROM waiting w LEFT JOIN comments c ON c.project_id = w.project_id AND c.id = w.thread_id JOIN projects p ON p.id = w.project_id AND p.trashed = 0
         JOIN members m ON m.project_id = w.project_id AND m.user_id = w.user_id JOIN users u ON u.id = w.who
         WHERE w.user_id = ? ORDER BY w.at DESC, w.rowid DESC`,
      )
      .all(userId) as unknown as Row[];
    const nameOf = this.names(rows.map((r) => r.text));
    const items = rows.map((r) => {
      const text = readable(r.text, (id) => nameOf[id]).replace(/\s+/g, ' ');
      return {
        id: r.id,
        kind: r.kind,
        project: { id: r.project_id, name: r.project },
        who: { id: r.who, name: r.who_name, color: colorIn(this.db, r.project_id, r.who) },
        file: r.file,
        threadId: r.thread_id,
        text: text.length > 160 ? `${text.slice(0, 159)}…` : text,
        ...(r.quote && { quote: r.quote }),
        mine: !!r.mine,
        role: r.role,
        count: r.count,
        at: r.at,
        seen: !!r.seen,
      };
    });
    return { items, unseen: items.filter((i) => !i.seen).length };
  }

  /** The names of the people that these messages mention. */
  names(bodies: string[]): Record<string, string> {
    const out: Record<string, string> = {};
    const find = this.db.prepare('SELECT name FROM users WHERE id = ?');
    for (const id of new Set(bodies.flatMap(mentionedIn))) {
      const u = find.get(id) as { name: string } | undefined;
      if (u) out[id] = u.name;
    }
    return out;
  }

  /** Takes things off lists, and tells the people whose lists they were. */
  drop(where: string, ...values: (string | number)[]) {
    const gone = this.db.prepare(`DELETE FROM waiting WHERE ${where} RETURNING user_id`).all(...values) as { user_id: string }[];
    for (const id of new Set(gone.map((g) => g.user_id))) this.events.tell(id, { type: 'waiting' });
  }

  /** The person went to look. News is done with then; work stays, marked as seen. */
  opened(userId: string, id: string) {
    this.drop(
      "user_id = ? AND id = ? AND (kind IN ('added', 'answer', 'owner', 'finished', 'commented', 'resolved', 'accepted', 'rejected') OR (kind = 'mention' AND thread_id IS NULL))",
      userId,
      id,
    );
    this.db.prepare('UPDATE waiting SET seen = 1 WHERE user_id = ? AND id = ?').run(userId, id);
    this.events.tell(userId, { type: 'waiting' });
  }

  allSeen(userId: string) {
    this.db.prepare('UPDATE waiting SET seen = 1 WHERE user_id = ?').run(userId);
    this.events.tell(userId, { type: 'waiting' });
  }

  /** A message in a thread, or in the chat when there is no thread. `reopened` thought that the thread was dealt with. */
  message(projectId: string, from: string, body: string, thread?: { id: string; file: string | null; comment: string }, reopened: string[] = []) {
    const named = mentionedIn(body).filter((id) => id !== from && this.isMember(projectId, id));
    for (const id of named) this.add(id, projectId, 'mention', from, { file: thread?.file, thread: thread?.id, comment: thread?.comment, text: body });
    if (!thread) return;
    // Whoever answers has seen what the others said.
    this.drop("user_id = ? AND thread_id = ? AND kind IN ('mention', 'reply', 'reopened', 'commented')", from, thread.id);
    const told = new Set([...named, ...reopened]);
    for (const id of reopened) this.reopened(id, projectId, from, { ...thread, text: body });
    if (thread.id === thread.comment) {
      const { owner } = this.db.prepare('SELECT owner_id AS owner FROM projects WHERE id = ?').get(projectId) as { owner: string };
      if (!told.has(owner)) this.more(owner, projectId, 'commented', from, { text: body, thread: thread.id, file: thread.file });
    }
    const there = this.db.prepare('SELECT DISTINCT user_id FROM comments WHERE project_id = ? AND thread_id = ?').all(projectId, thread.id) as {
      user_id: string;
    }[];
    for (const { user_id: id } of there)
      if (id !== from && !told.has(id) && this.isMember(projectId, id))
        this.add(id, projectId, 'reply', from, { file: thread.file, thread: thread.id, comment: thread.comment, text: body });
  }

  /** A thread is open again, for someone who took it as dealt with. */
  reopened(userId: string, projectId: string, who: string, thread: { id: string; file: string | null; comment?: string; text: string }) {
    if (this.isMember(projectId, userId))
      this.add(userId, projectId, 'reopened', who, { file: thread.file, thread: thread.id, comment: thread.comment, text: thread.text });
  }

  private isMember(projectId: string, userId: string) {
    return !!this.db.prepare('SELECT 1 FROM members WHERE project_id = ? AND user_id = ?').get(projectId, userId);
  }

  /** How many undecided suggestions each person has in a file, and who just made new ones. */
  suggestions(projectId: string, file: string, count: Map<string, number>, fresh: Set<string>) {
    const known = this.db.prepare("SELECT DISTINCT who FROM waiting WHERE project_id = ? AND kind = 'suggestion' AND file = ?").all(projectId, file) as {
      who: string;
    }[];
    for (const { who } of known) {
      const n = count.get(who);
      if (!n) this.drop("project_id = ? AND kind = 'suggestion' AND file = ? AND who = ?", projectId, file, who);
      else this.db.prepare("UPDATE waiting SET count = ? WHERE project_id = ? AND kind = 'suggestion' AND file = ? AND who = ?").run(n, projectId, file, who);
    }
    if (!fresh.size) return;
    const deciders = this.db.prepare("SELECT user_id FROM members WHERE project_id = ? AND role IN ('owner', 'editor')").all(projectId) as {
      user_id: string;
    }[];
    for (const who of fresh) for (const { user_id: id } of deciders) this.add(id, projectId, 'suggestion', who, { file, count: count.get(who) });
  }

  /** Someone left a project or was taken out of it. */
  left(projectId: string, userId: string) {
    this.drop("project_id = ? AND (user_id = ? OR (who = ? AND kind = 'access'))", projectId, userId, userId);
  }
}
