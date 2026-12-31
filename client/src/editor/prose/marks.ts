import { forEachDiagnostic, type Diagnostic } from '@codemirror/lint';
import { StateEffect, type EditorState, type Extension, type Text } from '@codemirror/state';
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view';
import { replaceDiagnostics } from '../diagnostics';
import type { Answer, Checker } from './checker';
import type { PaperMark } from './lint';

const SOURCE = 'prose';
const WAIT = 900;
/** So many marks are drawn in one file. A paper with more of them is in another language, or not yet a paper. */
const MOST = 3000;

/** What the marks in the text need from the page around them. */
export interface ProseHost {
  checker: Checker;
  /** Another one when a word was added or a mark was put away. */
  version: unknown;
  /** Whether a mark is still wanted. */
  wants(m: PaperMark): boolean;
  /** Puts a word on the list of someone's own words. */
  learn(word: string): void;
  /** Never says this about these words again. */
  putAway(m: PaperMark): void;
  /** Asks a model for another sentence. Missing when none is set up. */
  rewrite?(from: number, to: number): void;
  /** The marks in the open file are other ones now. */
  marked(): void;
}

interface ProseDiagnostic extends Diagnostic {
  mark: PaperMark;
  /** The source that the mark was made for. */
  was: string;
}
/** A mark where it stands now. */
export interface PlacedMark extends PaperMark {
  /** What someone can do about it, the best first. */
  acts: { label: string; fix: boolean; run: (view: EditorView) => void }[];
}

/** Has the marks drawn again without reading the text again. */
export const refreshProse = StateEffect.define<null>();

/** The marks of the writing checker, in the order of the text. */
export function proseIn(state: EditorState, from = 0, to = state.doc.length): PlacedMark[] {
  const out: PlacedMark[] = [];
  forEachDiagnostic(state, (d, a, b) => {
    if (d.source !== SOURCE || b < from || a > to) return;
    const { mark } = d as ProseDiagnostic;
    out.push({
      ...mark,
      from: a,
      to: b,
      acts: (d.actions ?? []).map((x, i) => ({
        label: x.name,
        fix: i < mark.fixes.length,
        // Something may have changed since, so the mark says itself where it is.
        run: (view) => forEachDiagnostic(view.state, (now, f, t) => (now as ProseDiagnostic).mark === mark && x.apply(view, f, t)),
      })),
    });
  });
  return out.sort((x, y) => x.from - y.from);
}

/** Puts one text in place of another as one edit, which becomes a suggestion where edits do. */
function put(view: EditorView, from: number, to: number, was: string, now: string) {
  if (view.state.sliceDoc(from, to) !== was) return;
  // Words that go take one of the spaces around them along.
  const end = !now && /\s/.test(view.state.sliceDoc(to, to + 1)) ? to + 1 : to;
  view.dispatch({ changes: { from, to: end, insert: now }, userEvent: 'input.fix' });
}

export const areaName = { spelling: 'Spelling', grammar: 'Grammar', clarity: 'Clarity', consistency: 'Consistency' } as const;
/** A fix as it reads, for a button. */
export const readable = (tex: string) =>
  tex
    .replace(/\\ldots\{\}/g, '…')
    .replace(/\\([%&#_$])/g, '$1')
    .replace(/``/g, '“')
    .replace(/''/g, '”')
    .replace(/'/g, '’') || 'Take it out';

function asDiagnostic(m: PaperMark, state: EditorState, host: () => ProseHost | null): ProseDiagnostic {
  const { readOnly } = state;
  const was = state.sliceDoc(m.from, m.to);
  const act = (name: string, run: (view: EditorView, from: number, to: number) => void, markClass?: string) => ({
    name,
    apply: run,
    ...(markClass && { markClass }),
  });
  const mark = readOnly ? { ...m, fixes: [] } : m;
  return {
    from: m.from,
    to: m.to,
    severity: 'hint',
    source: SOURCE,
    markClass: `cm-prose ${m.area === 'spelling' || m.area === 'grammar' ? 'wrong' : 'better'}`,
    message: m.message,
    mark,
    was,
    renderMessage: () => {
      const box = document.createElement('div');
      const kind = document.createElement('b');
      kind.textContent = areaName[m.area];
      const says = document.createElement('div');
      says.textContent = m.message;
      box.append(kind, says);
      return box;
    },
    actions: [
      ...mark.fixes.map((f) => act(readable(f), (view, from, to) => put(view, from, to, was, f), 'fix')),
      ...(!readOnly && host()?.rewrite && m.sentence && (m.area === 'clarity' || m.area === 'grammar')
        ? [
            act('Rewrite this sentence', (view, from, to) =>
              host()?.rewrite?.(Math.max(0, from - m.sentence![0]), Math.min(view.state.doc.length, to + m.sentence![1])),
            ),
          ]
        : []),
      ...(m.area === 'spelling' ? [act('Add to my words', () => host()?.learn(m.said))] : []),
      act('Not a mistake', () => host()?.putAway(m)),
    ],
  };
}

/** Marks what the writing checker finds in the open file. The reading itself happens in a worker. */
export function proseMarks(host: () => ProseHost | null, path: string): Extension {
  return ViewPlugin.fromClass(
    class {
      timer = 0;
      /** The text that was sent last, and the number that its answer will have. */
      sent: Text | null = null;
      id = 0;
      /** What there is to say about the text as it is now. Null while nobody knows. */
      all: PaperMark[] | null = null;
      line = -1;
      /** Something was typed in this line since the cursor came to it. */
      typing = false;
      drawn: string | null = null;
      unlisten = () => {};
      constructor(readonly view: EditorView) {
        this.unlisten = host()?.checker.listen((a) => this.hear(a)) ?? this.unlisten;
        this.later(0);
      }
      update(u: ViewUpdate) {
        const { head } = u.state.selection.main;
        const line = u.state.doc.lineAt(head).number;
        if (u.docChanged) {
          let typed = false;
          u.changes.iterChangedRanges((_a, _b, from, to) => void (typed ||= from <= head && head <= to));
          this.typing = typed || (this.typing && line === this.line);
          this.all = null;
          this.drawn = null;
          this.later(WAIT);
          this.dropTouched(u);
        } else if (line !== this.line) {
          this.typing = false;
          if (this.all) this.later(WAIT / 3);
        } else if ((u.selectionSet || u.focusChanged) && this.all) this.later(WAIT / 3);
        if (u.transactions.some((tr) => tr.effects.some((e) => e.is(refreshProse)))) this.later(0);
        this.line = line;
      }
      later(ms: number) {
        clearTimeout(this.timer);
        this.timer = window.setTimeout(() => this.run(), ms);
      }
      run() {
        const { doc } = this.view.state;
        if (this.sent === doc && this.all) return this.show();
        if (this.sent === doc || doc.length > 1_500_000) return;
        this.sent = doc;
        this.id = host()?.checker.text(path, doc.toString()) ?? 0;
      }
      hear(a: Answer) {
        // An answer about a text that is gone would mark the wrong words.
        if (a.path !== path || a.id !== this.id || this.view.state.doc !== this.sent) return;
        this.all = a.marks;
        // Not at once: the page draws its list from the same answer, and both in one go could be felt in a long file.
        this.later(0);
      }
      show() {
        const { state } = this.view;
        const h = host();
        if (!h || !this.all) return;
        const head = this.view.hasFocus && !state.readOnly && this.typing ? state.selection.main.head : -1;
        // Nobody has misspelled a word that they are still writing.
        const list = this.all.filter((m) => h.wants(m) && !(m.from <= head && head <= m.to)).slice(0, MOST);
        const now = list.map((m) => `${m.from} ${m.to} ${m.rule} ${m.fixes[0]}`).join();
        if (now === this.drawn) return;
        this.drawn = now;
        this.view.dispatch(
          replaceDiagnostics(
            state,
            SOURCE,
            list.map((m) => asDiagnostic(m, state, host)),
          ),
        );
        setTimeout(() => this.view.dom.isConnected && host()?.marked());
      }
      /** A mark on words that were changed goes at once, and doesn't wait until the text was read again. */
      dropTouched(u: ViewUpdate) {
        const gone = new Set<Diagnostic>();
        u.changes.iterChangedRanges((from, to) => {
          forEachDiagnostic(u.startState, (d, a, b) => {
            if (d.source === SOURCE && a <= to && b >= from) gone.add(d);
          });
        });
        if (!gone.size) return;
        queueMicrotask(() => {
          if (!this.view.dom.isConnected) return;
          const rest: Diagnostic[] = [];
          forEachDiagnostic(this.view.state, (d, from, to) => {
            if (d.source === SOURCE && !gone.has(d)) rest.push({ ...d, from, to });
          });
          this.view.dispatch(replaceDiagnostics(this.view.state, SOURCE, rest));
          host()?.marked();
        });
      }
      destroy() {
        clearTimeout(this.timer);
        this.unlisten();
        const { view } = this;
        queueMicrotask(() => {
          if (view.dom.isConnected) view.dispatch(replaceDiagnostics(view.state, SOURCE, []));
          host()?.marked();
        });
      }
    },
  );
}
