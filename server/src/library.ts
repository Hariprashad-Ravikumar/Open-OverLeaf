import { parseBib, searchCitations, tidy, type BibEntry, type Citation } from '../../shared/bibtex.js';
import { freshEntries, libraryEntry, libraryFile, marksOf, type LibraryEntry } from '../../shared/references.js';
import type { DB } from './db.js';
import { newId } from './security.js';
import { HttpError } from './service.js';

type Row = Citation & { id: string; bibtex: string };

/** The entries a person keeps for all their projects. Nobody else sees them. */
export class Library {
  constructor(private db: DB) {}

  search(userId: string, query: string, limit = 80): { total: number; entries: Omit<LibraryEntry, 'hay'>[] } {
    const rows = this.db
      .prepare(
        "SELECT id, key, type, title, authors, year, venue, hay, '' AS file, 0 AS line, bibtex FROM library WHERE user_id = ? ORDER BY created_at DESC, rowid DESC",
      )
      .all(userId) as unknown as Row[];
    const found = searchCitations(rows, query.slice(0, 300), limit) as Row[];
    return { total: rows.length, entries: found.map(({ hay: _hay, ...e }) => ({ ...e })) };
  }

  bibtex(userId: string, id: string): string {
    const row = this.db.prepare('SELECT bibtex FROM library WHERE user_id = ? AND id = ?').get(userId, id) as { bibtex: string } | undefined;
    if (!row) throw new HttpError(404, 'That entry is no longer in your library');
    return row.bibtex;
  }

  /** Adds every entry in a BibTeX text that isn't there yet. */
  add(userId: string, text: string): { added: number; existing: number } {
    const have = this.db.prepare('SELECT marks FROM library WHERE user_id = ?').all(userId) as { marks: string }[];
    const { fresh, existing } = freshEntries(
      text,
      have.flatMap((r) => JSON.parse(r.marks) as string[]),
      have.length,
    );
    const put = this.db.prepare(
      'INSERT INTO library (id, user_id, key, type, title, authors, year, venue, hay, marks, bibtex, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const now = Date.now();
    const save = (e: BibEntry) => {
      const l = libraryEntry(newId(9), e);
      put.run(l.id, userId, l.key, l.type, l.title, l.authors, l.year, l.venue, l.hay, JSON.stringify(marksOf(e)), l.bibtex, now);
    };
    this.db.exec('BEGIN');
    try {
      fresh.forEach(save);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return { added: fresh.length, existing };
  }

  /** Answers with what was removed, so that it can be put back. */
  remove(userId: string, id: string): { bibtex: string } {
    const bibtex = this.bibtex(userId, id);
    this.db.prepare('DELETE FROM library WHERE user_id = ? AND id = ?').run(userId, id);
    return { bibtex };
  }

  file(userId: string): string {
    return libraryFile((this.db.prepare('SELECT bibtex FROM library WHERE user_id = ? ORDER BY key').all(userId) as { bibtex: string }[]).map((r) => r.bibtex));
  }
}

/** One entry of a project's .bib file, with the @string names in it written out. */
export function entryIn(text: string | null, key: string): string {
  const entry = parseBib(text ?? '').find((e) => e.key === key);
  if (!entry) throw new HttpError(404, 'That entry is no longer in the file');
  return tidy(entry, key);
}
