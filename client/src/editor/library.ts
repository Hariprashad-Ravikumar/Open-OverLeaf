import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import type { EditorView } from '@codemirror/view';
import { get, post } from '../api';
import { toastError } from '../components/ui';
import { bare } from '../../../shared/bibtex';
import type { Added, LibraryEntry } from '../../../shared/references';
import { citeArgument, type SymbolSource } from './latex';
import { sayAdded } from './references/shared';

interface Options {
  projectId: string;
  symbols: SymbolSource;
  /** Whether the person's changes are suggestions. */
  suggesting: () => boolean;
}

/** Offers entries of the person's own library inside \cite{}, after the ones this project has. */
export function libraryCompletions({ projectId, symbols, suggesting }: Options) {
  return async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    const arg = citeArgument(ctx);
    if (!arg) return null;
    const found = await get<{ entries: LibraryEntry[] }>(`/api/library?q=${encodeURIComponent(arg.query)}`).catch(() => null);
    if (!found || ctx.aborted) return null;
    const cites = symbols.get()?.cites ?? [];
    const here = new Set(cites.map((c) => `${bare(c.title)}:${c.year}`));
    const options = found.entries
      .filter((e) => !here.has(`${bare(e.title)}:${e.year}`))
      .slice(0, 20)
      .map((e): Completion => ({
        label: e.key,
        detail: [[e.authors, e.year].filter(Boolean).join(' '), 'from your library'].filter(Boolean).join(' · '),
        info: e.title ? `${e.title}${e.venue ? `. ${e.venue}` : ''}` : undefined,
        type: 'constant',
        apply: (view, _c, from, to) => void take(view, e, from, to),
      }));
    return options.length ? { from: arg.from, options, filter: false } : null;
  };

  /** Cites the entry at once and adds it to the project. The key changes when another paper has it already. */
  async function take(view: EditorView, e: LibraryEntry, from: number, to: number) {
    view.dispatch({ changes: { from, to, insert: e.key }, selection: { anchor: from + e.key.length }, userEvent: 'input.complete' });
    try {
      const r = await post<Added & { loaded: boolean; suggested: boolean }>(`/api/projects/${projectId}/refs/add`, { library: e.id, suggest: suggesting() });
      if (r.key !== e.key) swap(view, from, e.key, r.key);
      sayAdded(r);
    } catch (err) {
      swap(view, from, e.key, '');
      toastError(err);
    }
  }
}

/** Replaces a key that was just put in. People may have typed above it since. */
function swap(view: EditorView, near: number, from: string, to: string) {
  const text = view.state.doc.toString();
  let at = -1;
  for (let i = text.indexOf(from); i >= 0; i = text.indexOf(from, i + 1)) if (at < 0 || Math.abs(i - near) < Math.abs(at - near)) at = i;
  if (at >= 0) view.dispatch({ changes: { from: at, to: at + from.length, insert: to }, userEvent: 'input.complete' });
}
