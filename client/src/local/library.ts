import { parseBib, searchCitations, type BibEntry } from '../../../shared/bibtex';
import { HttpError } from '../../../shared/errors';
import { freshEntries, libraryEntry, libraryFile, marksOf, type LibraryEntry } from '../../../shared/references';
import type { Store } from './store';

interface Kept {
  id: string;
  bibtex: string;
  at: number;
}
interface Known {
  kept: Kept;
  entry: BibEntry;
  shown: LibraryEntry;
}

/** The entries someone keeps for all their projects, in the same database as the projects. */
export class LocalLibrary {
  private all: Promise<Known[]> | null = null;

  constructor(
    private store: Store,
    private save: (changes: Record<string, unknown>) => Promise<void>,
    private newId: () => string,
  ) {}

  /** Another tab changed it. */
  forget() {
    this.all = null;
  }

  private list(): Promise<Known[]> {
    return (this.all ??= this.store.list<Kept>('library/').then((rows) =>
      rows
        .flatMap(([, kept]) =>
          parseBib(kept.bibtex)
            .slice(0, 1)
            .map((entry) => ({ kept, entry, shown: libraryEntry(kept.id, entry) })),
        )
        .sort((a, b) => b.kept.at - a.kept.at),
    ));
  }

  async search(query: string): Promise<{ total: number; entries: LibraryEntry[] }> {
    const all = await this.list();
    return {
      total: all.length,
      entries: searchCitations(
        all.map((k) => k.shown),
        query,
        80,
      ) as LibraryEntry[],
    };
  }

  async bibtex(id: string): Promise<string> {
    const found = (await this.list()).find((k) => k.kept.id === id);
    if (!found) throw new HttpError(404, 'That entry is no longer in your library');
    return found.kept.bibtex;
  }

  async add(text: string): Promise<{ added: number; existing: number }> {
    const all = await this.list();
    const { fresh, existing } = freshEntries(
      text,
      all.flatMap((k) => marksOf(k.entry)),
      all.length,
    );
    const now = Date.now();
    const rows: Kept[] = fresh.map((e) => {
      const id = this.newId();
      return { id, bibtex: libraryEntry(id, e).bibtex, at: now };
    });
    await this.save(Object.fromEntries(rows.map((r) => [`library/${r.id}`, r])));
    this.forget();
    return { added: rows.length, existing };
  }

  async remove(id: string): Promise<{ bibtex: string }> {
    const bibtex = await this.bibtex(id);
    await this.save({ [`library/${id}`]: undefined });
    this.forget();
    return { bibtex };
  }

  async file(): Promise<string> {
    return libraryFile((await this.list()).map((k) => k.kept.bibtex).sort());
  }
}
