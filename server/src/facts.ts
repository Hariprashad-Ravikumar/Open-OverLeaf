import type { DB } from './db.js';
import type { LastCompile } from '../../shared/desk.js';

interface FactRow {
  project_id: string;
  words: number | null;
  pages: number | null;
  state: LastCompile['state'] | null;
  errors: number;
  compiled_at: number | null;
}

/** What the projects page may spend on counting words again before it answers. */
const COUNTING_MS = 60;

/**
 * Small numbers about each project for the projects page: words, pages, how the last compile went, and what waits.
 * They are stored when something happens, so that a list of projects never has to read the projects.
 */
export class Facts {
  /** Projects whose text has changed since the last count. */
  private stale = new Set<string>();

  constructor(
    private db: DB,
    /** These read a project's text. The first one calls `words` with what it finds. */
    private count: { words(projectId: string): void; suggestions(projectId: string): { path: string; count: number }[] },
  ) {}

  private has(projectId: string) {
    return !!this.db.prepare('SELECT 1 FROM project_facts WHERE project_id = ?').get(projectId);
  }

  changed(projectId: string) {
    this.stale.add(projectId);
  }

  words(projectId: string, words: number) {
    this.stale.delete(projectId);
    this.db
      .prepare(
        'INSERT INTO project_facts (project_id, words) SELECT id, ? FROM projects WHERE id = ? ON CONFLICT(project_id) DO UPDATE SET words = excluded.words',
      )
      .run(words, projectId);
  }

  countWords(projectId: string) {
    try {
      this.count.words(projectId);
    } catch (e) {
      // A count is no reason to fail a compile or a save.
      this.stale.delete(projectId);
      console.error('[words]', (e as Error).message);
    }
  }

  /** Saves the count when the text has changed since. */
  settle(projectId: string) {
    if (this.stale.has(projectId)) this.countWords(projectId);
  }

  compiled(projectId: string, state: LastCompile['state'], errors: number, pages: number | undefined) {
    this.countWords(projectId);
    this.db
      .prepare('UPDATE project_facts SET state = ?, errors = ?, pages = coalesce(?, pages), compiled_at = ? WHERE project_id = ?')
      .run(state, errors, pages ?? null, Date.now(), projectId);
  }

  suggestions(projectId: string, file: string, n: number) {
    if (!n) this.db.prepare('DELETE FROM open_suggestions WHERE project_id = ? AND file = ?').run(projectId, file);
    else
      this.db
        .prepare(
          'INSERT INTO open_suggestions (project_id, file, n) SELECT id, ?, ? FROM projects WHERE id = ? ON CONFLICT(project_id, file) DO UPDATE SET n = excluded.n',
        )
        .run(file, n, projectId);
  }

  renamed(projectId: string, from: string, to: string) {
    this.db
      .prepare("UPDATE OR REPLACE open_suggestions SET file = ? || substr(file, ?) WHERE project_id = ? AND (file = ? OR substr(file, 1, ?) = ? || '/')")
      .run(to, from.length + 1, projectId, from, from.length + 1, from);
  }

  copied(from: string, to: string) {
    this.db.prepare('INSERT INTO open_suggestions (project_id, file, n) SELECT ?, file, n FROM open_suggestions WHERE project_id = ?').run(to, from);
    this.changed(to);
  }

  /** Someone opened a project, or left it. Projects from before these numbers existed are counted now. */
  visit(projectId: string, userId: string) {
    const { changes } = this.db
      .prepare(
        'INSERT INTO visits (user_id, project_id, at) SELECT user_id, project_id, ? FROM members WHERE user_id = ? AND project_id = ? ON CONFLICT(user_id, project_id) DO UPDATE SET at = excluded.at',
      )
      .run(Date.now(), userId, projectId);
    if (!changes || this.has(projectId)) return;
    this.countWords(projectId);
    for (const { path, count } of this.count.suggestions(projectId)) this.suggestions(projectId, path, count);
  }

  /** The numbers of every project someone is in. */
  of(userId: string) {
    const until = Date.now() + COUNTING_MS;
    const mine = 'project_id IN (SELECT project_id FROM members WHERE user_id = ?)';
    const all = <T>(sql: string) => this.db.prepare(sql).all(userId) as unknown as T[];
    if (this.stale.size)
      for (const { project_id: id } of all<{ project_id: string }>('SELECT project_id FROM members WHERE user_id = ?'))
        if (this.stale.has(id) && Date.now() < until) this.countWords(id);
    const byProject = <T extends { project_id: string }>(rows: T[]) => new Map(rows.map((r) => [r.project_id, r]));
    const facts = byProject(all<FactRow>(`SELECT * FROM project_facts WHERE ${mine}`));
    const suggestions = byProject(
      all<{ project_id: string; n: number }>(`SELECT project_id, sum(n) AS n FROM open_suggestions WHERE ${mine} GROUP BY project_id`),
    );
    const remarks = byProject(
      all<{ project_id: string; n: number }>(
        `SELECT project_id, count(DISTINCT thread_id) AS n FROM comments WHERE resolved = 0 AND id = thread_id AND ${mine} GROUP BY project_id`,
      ),
    );
    const visits = byProject(all<{ project_id: string; at: number }>('SELECT project_id, at FROM visits WHERE user_id = ?'));
    const finished = byProject(all<{ project_id: string; at: number }>('SELECT project_id, at FROM finished WHERE user_id = ?'));
    return (id: string) => {
      const f = facts.get(id);
      return {
        words: f?.words ?? null,
        pages: f?.pages ?? null,
        compile: f?.state && f.compiled_at ? { state: f.state, errors: f.errors, at: f.compiled_at } : null,
        suggestions: suggestions.get(id)?.n ?? 0,
        remarks: remarks.get(id)?.n ?? 0,
        visitedAt: visits.get(id)?.at ?? null,
        finishedAt: finished.get(id)?.at ?? null,
      };
    };
  }
}
