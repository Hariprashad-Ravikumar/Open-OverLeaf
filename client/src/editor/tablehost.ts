import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { macrosOf, mask, type TextChange } from '../../../shared/latex';
import type { Symbols } from '../api';
import { readTable } from './table';
import type { GridHost } from './tablegrid';

/** What a grid needs from the editor around it, in the text or in a window. */
export interface TableTools {
  symbols: () => Symbols | null;
  /** The undo steps, which are shared with typing. */
  undo: () => { undo(): unknown; redo(): unknown; stopCapturing(): void } | undefined;
  say: (text: string) => void;
  rename?: (kind: 'label', from: string, to: string) => void;
}

const loads = (src: string, pkg: string) =>
  new RegExp(`\\\\(?:usepackage|RequirePackage)\\s*(?:\\[[^\\]]*\\])?\\s*\\{[^}]*(?<![\\w-])${pkg}(?![\\w-])`).test(src);

/** The change that makes a document load a package, null when it does already, or false when its preamble is elsewhere. */
export function loadPackage(src: string, pkg: string, project: string[] = []): TextChange | null | false {
  const clean = mask(src);
  if (loads(clean, pkg) || project.includes(pkg)) return null;
  const cls = /\\documentclass\s*(?:\[[^\]]*\])?\s*\{[^}]*\}[^\n]*/.exec(clean);
  if (!cls) return false;
  const body = clean.indexOf('\\begin{document}');
  const last = [...clean.slice(0, body < 0 ? undefined : body).matchAll(/^[ \t]*\\usepackage\s*(?:\[[^\]]*\])?\s*\{[^}]*\}[^\n]*/gm)].pop() ?? cls;
  const at = last.index! + last[0].length;
  return { from: at, to: at, insert: `\n\\usepackage{${pkg}}` };
}

/** The macros of the whole project, with this file's own ones on top. */
export const allMacros = (src: string, symbols: Symbols | null) => ({ ...symbols?.macros, ...macrosOf(src) });

/** Suggestions and comments on a stretch of text, read from what the editor has marked. */
function marksIn(view: EditorView, from: number, to: number): { who?: string; comment?: boolean } {
  const out: { who?: string; comment?: boolean } = {};
  for (const source of view.state.facet(EditorView.decorations)) {
    const set = typeof source === 'function' ? source(view) : source;
    set.between(from, to, (_a, _b, deco) => {
      const { class: cls, attributes, widget } = deco.spec as { class?: string; attributes?: { style?: string }; widget?: { who?: string } };
      if (cls === 'cm-suggested') out.who = /--who:([^;]+)/.exec(attributes?.style ?? '')?.[1];
      else if (cls === 'cm-comment-mark') out.comment = true;
      else if (widget?.who) out.who = widget.who;
    });
  }
  return out;
}

export function gridHost(view: EditorView, start: () => number | null, tools: TableTools, more: Pick<GridHost, 'leave' | 'code'>): GridHost {
  const read = () => {
    const from = start();
    if (from === null) return null;
    const src = view.state.doc.toString();
    const t = readTable(src, from);
    return t && { src, at: t.from };
  };
  return {
    ...more,
    read,
    readOnly: () => view.state.readOnly,
    change(changes, step) {
      if (step) tools.undo()?.stopCapturing();
      view.dispatch({ changes: [...changes].sort((a, b) => a.from - b.from || a.to - b.to), userEvent: 'table' });
      if (step) tools.undo()?.stopCapturing();
    },
    undo: () => tools.undo()?.undo(),
    redo: () => tools.undo()?.redo(),
    say: tools.say,
    load(pkg) {
      const c = loadPackage(view.state.doc.toString(), pkg, tools.symbols()?.packages);
      if (c === false) tools.say(`These lines need \\usepackage{${pkg}} in the main document.`);
      return c ? [c] : [];
    },
    rename: tools.rename && ((from, to) => tools.rename!('label', from, to)),
    marks: (from, to) => marksIn(view, from, to),
    macros: () => allMacros(view.state.doc.toString(), tools.symbols()),
  };
}

/** Puts the cursor in the text before or after a table. */
export function leaveTable(view: EditorView, from: number, to: number, after: boolean) {
  const { doc } = view.state;
  const pos = after ? Math.min(doc.length, doc.lineAt(to).to + 1) : Math.max(0, doc.lineAt(from).from - 1);
  view.dispatch({ selection: EditorSelection.cursor(pos), scrollIntoView: true });
  view.focus();
}
