import { forEachDiagnostic, setDiagnostics, type Diagnostic } from '@codemirror/lint';
import type { EditorState, Extension } from '@codemirror/state';
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view';
import type { LogEntry, Symbols } from '../api';
import { check, settled, type Known, type Problem } from './checks';
import type { WritingHost } from './host';
import { labelsNow } from './lookup';

/** Who made a mark: the checks while someone types, the compile, or the writing checker. */
export type Source = 'check' | 'compile' | 'prose';
const SOURCE: Source = 'check';
const WAIT = 600;

/** Puts new marks in place of the ones from the same source, and leaves the others where they are now. */
export function replaceDiagnostics(state: EditorState, source: Source, list: Diagnostic[]) {
  const rest: Diagnostic[] = [];
  forEachDiagnostic(state, (d, from, to) => {
    if (d.source !== source) rest.push({ ...d, from, to });
  });
  return setDiagnostics(state, [...rest, ...list]);
}

/** A mark in the text as it stands now, with a way to put it right if there is one. */
export interface Mark extends LogEntry {
  from: number;
  to: number;
  fix?: { label: string; run: (view: EditorView) => void };
}

/** The marks that the checks made. */
export function marksIn(state: EditorState, file: string): Mark[] {
  const out: Mark[] = [];
  forEachDiagnostic(state, (d, from, to) => {
    if (d.source !== SOURCE) return;
    const action = d.actions?.[0];
    const mark: Mark = {
      severity: 'warning',
      message: d.message,
      file,
      line: state.doc.lineAt(from).number,
      context: '',
      from,
      to,
    };
    // The text may have changed since, so the same mark is looked for again, as near to its place as it is.
    const run = (view: EditorView) => {
      let best: (() => void) | null = null;
      let far = Infinity;
      forEachDiagnostic(view.state, (now, a, b) => {
        if (now.source !== d.source || now.message !== d.message || Math.abs(a - from) >= far) return;
        far = Math.abs(a - from);
        best = () => now.actions?.[0]?.apply(view, a, b);
      });
      (best as (() => void) | null)?.();
    };
    out.push(action ? { ...mark, fix: { label: action.name, run } } : mark);
  });
  return out;
}

function known(doc: string, path: string, s: Symbols | null): Known {
  if (!s) return { labels: null, cites: null };
  const cites = s.cites.flatMap((c) => [c.key, ...(c.ids ?? [])]);
  return { labels: s.unsure.labels ? null : labelsNow(doc, path, s).map((l) => l.name), cites: s.unsure.cites || !cites.length ? null : cites };
}

const asDiagnostic = (p: Problem, readOnly: boolean): Diagnostic => ({
  from: p.from,
  to: p.to,
  severity: 'warning',
  source: SOURCE,
  markClass: 'cm-check',
  message: p.message,
  actions:
    p.fix && !readOnly
      ? [
          {
            name: p.fix.label,
            // The mark has moved along with the text since it was made.
            apply: (view, from) =>
              view.dispatch({
                changes: p.fix!.changes.map((c) => ({ from: c.from - p.from + from, to: c.to - p.from + from, insert: c.insert })),
                userEvent: 'input.fix',
              }),
          },
        ]
      : [],
});

/** Underlines what can't be right, once the person has left the line. */
export function typingChecks(host: () => WritingHost, path: string): Extension {
  return ViewPlugin.fromClass(
    class {
      timer = 0;
      line = -1;
      /** Something was typed in this line since the cursor came to it. */
      typing = false;
      asked = false;
      /** The names in the project are as new as they need to be. */
      sure = false;
      shown = 0;
      constructor(readonly view: EditorView) {
        this.later();
      }
      update(u: ViewUpdate) {
        const line = u.state.doc.lineAt(u.state.selection.main.head).number;
        if (u.docChanged || line !== this.line || u.focusChanged) this.later();
        if (u.docChanged || line !== this.line) this.typing = u.docChanged;
        if (u.docChanged) this.asked = this.sure = false;
        this.line = line;
      }
      later() {
        clearTimeout(this.timer);
        this.timer = window.setTimeout(() => this.run(), WAIT);
      }
      run() {
        const { state } = this.view;
        if (state.doc.length > 1_500_000) return;
        const doc = state.doc.toString();
        const all = check(doc, known(doc, path, host().symbols()));
        let list = settled(all, doc, this.view.hasFocus && !state.readOnly ? state.selection.main.head : null, this.typing);
        // A name that is missing may be new in another file, so ask before saying so.
        const named = list.filter((p) => p.name);
        if (named.length && !this.sure) {
          list = list.filter((p) => !p.name);
          if (!this.asked)
            void host()
              .fresh()
              .then(() => {
                this.sure = true;
                if (this.view.dom.isConnected) this.later();
              });
          this.asked = true;
        }
        if (!list.length && !this.shown) return;
        this.shown = list.length;
        this.view.dispatch(
          replaceDiagnostics(
            state,
            SOURCE,
            list.map((p) => asDiagnostic(p, state.readOnly)),
          ),
        );
        host().marked();
      }
      destroy() {
        clearTimeout(this.timer);
        const { view } = this;
        // Switched off: the marks go too, once the editor is done with this update.
        queueMicrotask(() => {
          if (view.dom.isConnected) view.dispatch(replaceDiagnostics(view.state, SOURCE, []));
          host().marked();
        });
      }
    },
  );
}
