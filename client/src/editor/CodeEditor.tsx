import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import * as Y from 'yjs';
import { yUndoManagerKeymap } from 'y-codemirror.next';
import { Compartment, EditorSelection, EditorState, RangeSetBuilder, StateEffect, StateField, type Extension } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
  showTooltip,
  WidgetType,
  type DecorationSet,
  type Tooltip,
  type ViewUpdate,
} from '@codemirror/view';
import { defaultKeymap, indentWithTab, toggleComment } from '@codemirror/commands';
import { bracketMatching, foldGutter, foldKeymap, HighlightStyle, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { lintGutter, type Diagnostic } from '@codemirror/lint';
import { tags as t } from '@lezer/highlight';
import { vim } from '@replit/codemirror-vim';
import { latexCompletions, latexKeymap, latexLanguage, type SymbolSource } from './latex';
import { libraryCompletions } from './library';
import type { Abbreviation } from './abbreviations';
import { textMenu } from './contextmenu';
import { abbreviations } from './expand';
import type { WritingHost } from './host';
import { headingNumbers, numbersIn, setNumbers } from './headingnumbers';
import { lookupTools } from './lookupview';
import { inMath } from './mathat';
import { mathPreview } from './mathpreview';
import { clearOfBar, measureAgain, watchWidth } from './measure';
import { noteMargin, setActive, setAnchors, type Anchor, type NoteMargin } from './notes/margin';
import { pasteTools } from './paste';
import { allMacros } from './tablehost';
import { collab, REVIEW_ORIGIN } from './tracked';
import { cardsStay, replaceDiagnostics } from './diagnostics';
import { marksIn, typingChecks, type Mark } from './typingchecks';
import { openText } from './opentext';
import type { ProsePrefs } from './prose/useProse';
import { proseMarks, refreshProse, type ProseHost } from './prose/marks';
import { applyTracked, settle, wordEdits, type Change } from '../../../shared/tracking';
import { Undo } from '../../../shared/undo';
import { api, isOffline, plain, type Comment, type LogEntry } from '../api';
import { textsOf } from '../keep';
import type { DocLink } from '../live';
import type { OutlineEntry } from './outline';
import type { OpenText } from '../texts';
import { Spinner, toast, toastError } from '../components/ui';

/** Where someone was in each file, for when they come back to it. */
const places = new Map<string, { anchor: number; head: number; top: number }>();

export interface EditorPrefs {
  fontSize: number;
  vim: boolean;
  wrap: boolean;
  /** Draw the formula under the cursor. On unless someone turned it off. */
  formulas?: boolean;
  /** Point out mistakes while someone types. On unless someone turned it off. */
  check?: boolean;
  /** Have a screen reader say a note when the cursor comes into its words. On unless someone turned it off. */
  sayNotes?: boolean;
  /** The writing checker. */
  prose?: ProsePrefs;
  abbreviations?: Abbreviation[];
}

export interface CodeEditorHandle {
  /** The file that is ready to work with, or null while it is still opening. */
  opened(): string | null;
  gotoLine(line: number): void;
  selectRange(from: number, to: number): void;
  /** Scrolls to a place without moving the cursor or the focus. */
  reveal(pos: number): void;
  /** The mistakes marked while someone types. */
  marks(): Mark[];
  /** Has a screen reader say something. */
  say(text: string): void;
  /** Selects part of a line. False while the file is still opening. */
  selectSpan(line: number, column: number, length: number): boolean;
  /** Returns an anchor for a comment on the current selection, or null when nothing is selected. */
  commentAnchor(): { anchor: string; quote: string } | null;
  resolveAnchor(anchor: string): { from: number; to: number } | null;
  text(): string;
  /** The editor itself, for tools that work on the text in their own way. */
  view(): EditorView | null;
  undoManager(): Y.UndoManager | undefined;
  focus(): void;
  /** Cites a paper at the cursor. Inside a \\cite{...} only the key goes in. */
  cite(key: string): void;
  /** Puts a symbol at the cursor, inside $ $ when the cursor is not in math. */
  insertMath(tex: string): void;
  /** Puts LaTeX around the selection, or a snippet at the cursor. `|` marks where the selection or cursor goes. */
  wrap(before: string, after: string): void;
  selection(): string;
  /** Changes a passage word by word, as suggestions by this person. */
  suggest(from: number, to: number, text: string): void;
  selectionRange(): { from: number; to: number };
  lineRange(first: number, last: number): { from: number; to: number; text: string } | null;
  /** Accepts or rejects suggestions; null means all of them. */
  settle(ids: string[] | null, accept: boolean): void;
  undo(): void;
  redo(): void;
}

interface Props {
  projectId: string;
  path: string;
  readOnly: boolean;
  user: { id: string; name: string; color: string };
  /** Edits become suggestions. */
  tracking: boolean;
  onChanges: (list: Change[]) => void;
  prefs: EditorPrefs;
  /** The language that the browser checks the spelling in, "off", or null for the browser's own. */
  spelling: string | null;
  /** Show the text formatted instead of as source. */
  visual: boolean;
  files: () => string[];
  symbols: SymbolSource;
  entries: LogEntry[];
  /** The contents of the paper. */
  outline: OutlineEntry[];
  comments: Comment[];
  /** The words of a comment that is being written. */
  draft: string | null;
  /** Draws the notes in the column beside the text. */
  notes: (margin: NoteMargin) => ReactNode;
  activeNote: string | null;
  onPickNote: (id: string | null) => void;
  /** A note in one sentence. */
  noteSays: (id: string) => string | null;
  onCompile: () => void;
  onComment: () => void;
  writing: WritingHost;
  /** The writing checker, while it is on. */
  prose: ProseHost | null;
  /** Missing when no model is set up. */
  onAssist?: () => void;
  onCursor: (line: number, column: number) => void;
  onText: (text: string, initial: boolean) => void;
  /** The file can't be open: it was deleted, or there is no connection and no copy here. */
  onGone: (reason: string, offline: boolean) => void;
  onStatus: (connected: boolean) => void;
}

const highlight = HighlightStyle.define([
  { tag: t.tagName, color: 'var(--cm-command)' },
  { tag: t.keyword, color: 'var(--cm-keyword)', fontWeight: '600' },
  { tag: t.atom, color: 'var(--cm-atom)' },
  { tag: t.number, color: 'var(--cm-number)' },
  { tag: t.comment, color: 'var(--cm-comment)', fontStyle: 'italic' },
  { tag: t.bracket, color: 'var(--cm-bracket)' },
  { tag: t.special(t.variableName), color: 'var(--cm-env)' },
  { tag: t.variableName, color: 'var(--cm-env)' },
  { tag: t.string, color: 'var(--cm-string)' },
  { tag: t.invalid, color: 'var(--cm-error)' },
]);

const baseTheme = EditorView.theme({
  '&': { height: '100%', color: 'var(--ink)', backgroundColor: 'var(--surface)' },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.6' },
  '.cm-content': { caretColor: 'var(--accent)', padding: '12px 0 40vh' },
  '.cm-gutters': { backgroundColor: 'var(--surface)', color: 'var(--ink-3)', border: 'none' },
  '.cm-activeLine': { backgroundColor: 'var(--editor-active)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--editor-active)', color: 'var(--ink)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: 'var(--editor-selection) !important' },
  '.cm-cursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '.cm-matchingBracket': { backgroundColor: 'var(--editor-match)', outline: '1px solid var(--accent-line)' },
  '.cm-tooltip': { backgroundColor: 'var(--surface)', border: 'none', borderRadius: '8px', boxShadow: 'var(--shadow-pop)' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'var(--pressed)', color: 'var(--ink)' },
  '.cm-panels': { backgroundColor: 'var(--surface)', color: 'var(--ink)', borderColor: 'var(--line)' },
  '.cm-searchMatch': { backgroundColor: 'var(--search-match)', boxShadow: 'inset 0 -2px 0 var(--amber-solid)' },
  '.cm-ySelectionInfo': { fontFamily: 'var(--sans)', fontSize: '11px', padding: '1px 4px', opacity: '1', borderRadius: '3px 3px 3px 0' },
  // Green and underlined is put in, red and struck is taken out. Whose it is stands in the note beside it.
  '.cm-suggested': { color: 'var(--green)', textDecoration: 'underline 1.5px', textUnderlineOffset: '3px' },
  '.cm-suggested span': { color: 'inherit' },
  '.cm-struck': { color: 'var(--red)', textDecoration: 'line-through 1.5px' },
  '.cm-change-now': { backgroundColor: 'var(--editor-match)' },
  '.cm-comment-mark': { backgroundColor: 'var(--comment-bg)', boxShadow: 'inset 0 -1.5px 0 var(--comment-line)' },
  '.cm-comment-mark.now': { boxShadow: 'inset 0 -3px 0 var(--comment-line)' },
});

function firstText(doc: string, from: number): number {
  const m = /\n[ \t]*(?=[^\s\\%])/.exec(doc.slice(from));
  return m ? from + m.index + m[0].length : Math.min(doc.length, from + 1);
}

/** Says what is wrong at the end of the line that TeX complained about, as well as in the gutter. */
class ErrorNote extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(o: ErrorNote) {
    return o.text === this.text;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-inline-error';
    el.textContent = this.text;
    el.title = this.text;
    return el;
  }
}
const setErrors = StateEffect.define<{ line: number; text: string }[]>();
const errorField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    // An edit on a line may well be the fix, so its note goes; the next compile says if it was not.
    if (tr.docChanged) {
      const touched = new Set<number>();
      tr.changes.iterChangedRanges((_a, _b, from, to) => {
        for (let l = tr.newDoc.lineAt(from).number; l <= tr.newDoc.lineAt(to).number; l++) touched.add(l);
      });
      deco = deco.map(tr.changes).update({ filter: (from) => !touched.has(tr.newDoc.lineAt(from).number) });
    }
    for (const e of tr.effects) {
      if (!e.is(setErrors)) continue;
      const b = new RangeSetBuilder<Decoration>();
      for (const { line, text } of [...e.value].sort((x, y) => x.line - y.line)) {
        const l = tr.state.doc.line(line);
        b.add(l.from, l.from, Decoration.line({ class: 'cm-line-error' }));
        b.add(l.to, l.to, Decoration.widget({ widget: new ErrorNote(text), side: 1 }));
      }
      deco = b.finish();
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const leftText = StateEffect.define<null>();

/** What to do with selected text, right where it was selected. */
function selectionTools(actions: () => { label: string; run: () => void }[]) {
  return StateField.define<Tooltip | null>({
    create: () => null,
    update(tip, tr) {
      if (tr.effects.some((e) => e.is(leftText))) return null;
      if (!tr.docChanged && !tr.selection) return tip;
      const s = tr.state.selection.main;
      // Only a deliberate selection by a person, not one that a jump or an undo made.
      if (s.empty || tr.docChanged || !tr.isUserEvent('select') || tr.state.sliceDoc(s.from, s.to).trim().length < 2) return null;
      return {
        pos: s.from,
        above: true,
        create: () => {
          const dom = document.createElement('div');
          dom.className = 'selection-tools';
          for (const a of actions()) {
            const b = document.createElement('button');
            b.textContent = a.label;
            b.onmousedown = (e) => e.preventDefault();
            b.onclick = a.run;
            dom.append(b);
          }
          return { dom };
        },
      };
    },
    provide: (f) => showTooltip.from(f),
  });
}

function encodeAnchor(ydoc: Y.Doc, ytext: Y.Text, from: number, to: number): string {
  const a = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(ytext, from));
  const b = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(ytext, to, -1));
  void ydoc;
  return JSON.stringify({ from: a, to: b });
}

function decodeAnchor(ydoc: Y.Doc, anchor: string): { from: number; to: number } | null {
  try {
    const { from, to } = JSON.parse(anchor);
    const a = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(from), ydoc);
    const b = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(to), ydoc);
    if (!a || !b) return null;
    return { from: a.index, to: Math.max(a.index, b.index) };
  } catch {
    return null;
  }
}

const spellingOf = (language: string | null) =>
  EditorView.contentAttributes.of({ spellcheck: String(language !== 'off'), ...(language && language !== 'off' ? { lang: language } : {}) });

export const CodeEditor = forwardRef<CodeEditorHandle, Props>(function CodeEditor(props, ref) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const yref = useRef<{ ydoc: Y.Doc; ytext: Y.Text; provider: DocLink; undo?: Y.UndoManager } | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const compartments = useRef({
    font: new Compartment(),
    vim: new Compartment(),
    ro: new Compartment(),
    wrap: new Compartment(),
    visual: new Compartment(),
    preview: new Compartment(),
    checks: new Compartment(),
    prose: new Compartment(),
    spelling: new Compartment(),
  });
  const [loading, setLoading] = useState(true);
  const [margin, setMargin] = useState<NoteMargin | null>(null);
  const [reopen, setReopen] = useState(0);

  useImperativeHandle(ref, () => ({
    opened: () => (viewRef.current ? props.path : null),
    gotoLine(line) {
      const view = viewRef.current;
      if (!view) return;
      const l = view.state.doc.line(Math.max(1, Math.min(line, view.state.doc.lines)));
      view.dispatch({
        selection: EditorSelection.cursor(l.from),
        effects: EditorView.scrollIntoView(l.from, { y: 'center' }),
      });
      view.focus();
    },
    selectRange(from, to) {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({ selection: EditorSelection.range(from, to), effects: EditorView.scrollIntoView(from, { y: 'center' }) });
      view.focus();
    },
    reveal(pos) {
      const view = viewRef.current;
      view?.dispatch({ effects: EditorView.scrollIntoView(Math.min(pos, view.state.doc.length), { y: 'center' }) });
    },
    marks: () => (viewRef.current ? marksIn(viewRef.current.state, props.path) : []),
    say: (text) => viewRef.current?.dispatch({ effects: EditorView.announce.of(text) }),
    selectSpan(line, column, length) {
      const view = viewRef.current;
      if (!view || line > view.state.doc.lines) return false;
      const l = view.state.doc.line(line);
      const from = Math.min(l.from + column, l.to);
      view.dispatch({ selection: EditorSelection.range(from, Math.min(from + length, l.to)), effects: EditorView.scrollIntoView(from, { y: 'center' }) });
      view.focus();
      return true;
    },
    commentAnchor() {
      const view = viewRef.current;
      const y = yref.current;
      if (!view || !y) return null;
      const { from, to } = view.state.selection.main;
      if (from === to) return null;
      return { anchor: encodeAnchor(y.ydoc, y.ytext, from, to), quote: view.state.sliceDoc(from, to).slice(0, 300) };
    },
    resolveAnchor(anchor) {
      const y = yref.current;
      return y ? decodeAnchor(y.ydoc, anchor) : null;
    },
    text: () => viewRef.current?.state.doc.toString() ?? '',
    view: () => viewRef.current,
    undoManager: () => yref.current?.undo,
    focus: () => viewRef.current?.focus(),
    cite(key) {
      const view = viewRef.current;
      if (!view) return;
      const { head } = view.state.selection.main;
      const before = view.state.sliceDoc(Math.max(0, head - 2000), head);
      const open = /\\[A-Za-z]*cite[A-Za-z]*\*?(?:\[[^\]]*\])*\{([^{}]*)$/.exec(before);
      const style = /\\usepackage(\[[^\]]*\])?\{[^}]*biblatex/.test(view.state.doc.toString()) ? '\\autocite' : '\\cite';
      const insert = open ? `${/[^,\s]\s*$/.test(open[1]) ? ',' : ''}${key}` : `${style}{${key}}`;
      view.dispatch({ changes: { from: head, insert }, selection: { anchor: head + insert.length }, scrollIntoView: true, userEvent: 'input' });
      view.focus();
    },
    insertMath(tex) {
      const view = viewRef.current;
      if (!view) return;
      const { from, to } = view.state.selection.main;
      const insert = inMath(view.state.sliceDoc(Math.max(0, from - 6000), from)) ? tex : `$${tex}$`;
      const spaced = /[A-Za-z]$/.test(insert) && /[A-Za-z]/.test(view.state.sliceDoc(to, to + 1)) ? `${insert} ` : insert;
      view.dispatch({
        changes: { from, to, insert: spaced },
        selection: { anchor: from + spaced.length - (insert.endsWith('$') ? 1 : 0) },
        userEvent: 'input',
      });
      view.focus();
    },
    wrap(before, after) {
      const view = viewRef.current;
      if (!view) return;
      const { from, to } = view.state.selection.main;
      const text = view.state.sliceDoc(from, to);
      view.dispatch({
        changes: { from, to, insert: before + text + after },
        selection: { anchor: from + before.length, head: from + before.length + text.length },
        scrollIntoView: true,
        userEvent: 'input',
      });
      view.focus();
    },
    undo() {
      yref.current?.undo?.undo();
      viewRef.current?.focus();
    },
    redo() {
      yref.current?.undo?.redo();
      viewRef.current?.focus();
    },
    selection() {
      const s = viewRef.current?.state;
      return s ? s.sliceDoc(s.selection.main.from, s.selection.main.to) : '';
    },
    selectionRange() {
      const m = viewRef.current?.state.selection.main;
      return { from: m?.from ?? 0, to: m?.to ?? 0 };
    },
    lineRange(first, last) {
      const doc = viewRef.current?.state.doc;
      if (!doc) return null;
      const from = doc.line(Math.max(1, Math.min(first, doc.lines))).from;
      const to = doc.line(Math.max(1, Math.min(last, doc.lines))).to;
      return { from, to, text: doc.sliceString(from, to) };
    },
    suggest(from, to, text) {
      const y = yref.current;
      if (!y) return;
      const edits = wordEdits(y.ytext.toString().slice(from, to), text, from);
      const { id, name } = propsRef.current.user;
      y.undo?.stopCapturing();
      y.ydoc.transact(() => applyTracked(y.ydoc, edits, { id, name }), REVIEW_ORIGIN);
      y.undo?.stopCapturing();
    },
    settle(ids, accept) {
      const y = yref.current;
      if (!y) return;
      // A decision is its own undo step, not part of typing just before or after it.
      y.undo?.stopCapturing();
      y.ydoc.transact(() => settle(y.ydoc, ids, accept), REVIEW_ORIGIN);
      y.undo?.stopCapturing();
    },
  }));

  // Fonts that come late and the change to the visual editor and back move lines without the editor noticing.
  const remeasure = useRef(() => {});
  remeasure.current = () => void (viewRef.current && measureAgain(viewRef.current));

  // Open the shared document and the editor.
  useEffect(() => {
    let disposed = false;
    let view: EditorView | null = null;
    let text: OpenText | null = null;
    let undo: Y.UndoManager | null = null;
    const place = `${props.projectId}/${props.path}`;
    setLoading(true);

    (async () => {
      try {
        const texts = await textsOf(props.user);
        if (disposed) return;
        text = await texts.open(props.projectId, props.path, {
          onStatus: (connected) => propsRef.current.onStatus(connected),
          onGone: (reason) => propsRef.current.onGone(reason, false),
          onAgain: (refused) => {
            if (refused)
              toast(
                'Your last change was not taken, because others had changed the same words or you may only suggest here. The file was opened again, so check your last suggestion.',
                'error',
              );
            setReopen((n) => n + 1);
          },
        });
      } catch (e) {
        if (!disposed) propsRef.current.onGone((e as Error).message, isOffline(e));
        return;
      }
      if (disposed) return text.leave();
      const { ydoc, ytext, link: provider } = text;
      provider.awareness.setLocalStateField('user', { name: props.user.name, color: props.user.color, colorLight: props.user.color + '33' });
      yref.current = { ydoc, ytext, provider };

      const undoManager = new Undo(ydoc);
      yref.current.undo = undoManager;
      undo = undoManager;
      const c = compartments.current;
      const p = propsRef.current;
      const isTex = /\.(tex|ltx|tikz)$/i.test(p.path);
      const extensions: Extension[] = [
        c.vim.of(p.prefs.vim ? vim() : []),
        !isTex
          ? []
          : abbreviations(
              () => propsRef.current.prefs.abbreviations ?? [],
              () => undoManager.stopCapturing(),
            ),
        // A dot beside every line with a long sentence would hide the ones that stop the compile.
        lintGutter({ markerFilter: (list) => list.filter((d) => d.source !== 'prose') }),
        lineNumbers(),
        highlightActiveLineGutter(),
        foldGutter(),
        highlightSpecialChars(),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        syntaxHighlighting(highlight),
        bracketMatching(),
        closeBrackets(),
        autocompletion({
          override: [
            latexCompletions(p.symbols),
            ...(p.readOnly ? [] : [libraryCompletions({ projectId: p.projectId, symbols: p.symbols, suggesting: () => propsRef.current.tracking })]),
          ],
          activateOnTyping: true,
          icons: false,
        }),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        search({ top: true }),
        EditorState.phrases.of({
          next: 'Next',
          previous: 'Previous',
          all: 'Select all',
          'match case': 'Match case',
          regexp: 'Regular expression',
          'by word': 'Whole words',
          replace: 'Replace',
          'replace all': 'Replace all',
          Replace: 'Replace with',
        }),
        latexLanguage,
        latexKeymap(
          () => propsRef.current.onCompile(),
          () => propsRef.current.onComment(),
        ),
        keymap.of([
          { key: 'Mod-/', run: toggleComment },
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...foldKeymap,
          ...completionKeymap,
          ...yUndoManagerKeymap,
          indentWithTab,
        ]),
        collab(ytext, provider.awareness, undoManager, {
          tracking: () => (propsRef.current.tracking ? { id: propsRef.current.user.id, name: propsRef.current.user.name } : null),
          onChanges(list) {
            if (disposed) return;
            const anchors = list.map((c): Anchor => ({ id: c.ids.join(), kind: 'suggestion', from: c.from, to: c.to }));
            viewRef.current?.dispatch({ effects: setAnchors.of({ kinds: ['suggestion'], list: anchors }) });
            propsRef.current.onChanges(list);
          },
        }),
        noteMargin({
          onReady: setMargin,
          onPick: (id) => propsRef.current.onPickNote(id),
          says: (id) => (propsRef.current.prefs.sayNotes === false ? null : propsRef.current.noteSays(id)),
        }),
        c.visual.of([]),
        c.preview.of([]),
        c.checks.of([]),
        c.prose.of([]),
        isTex || /\.bib$/i.test(p.path)
          ? lookupTools(
              () => propsRef.current.writing,
              p.path,
              (doc) => allMacros(doc, propsRef.current.symbols.get()),
            )
          : [],
        textMenu(() => propsRef.current.writing),
        openText(p.path, (u) => propsRef.current.writing.changed(u)),
        // A table in a .csv file should stay as it is.
        !isTex
          ? []
          : pasteTools({
              files: () => propsRef.current.files(),
              upload: async (path, file) =>
                void (await api('PUT', `/api/projects/${props.projectId}/upload?path=${encodeURIComponent(path)}`, file, { raw: true })),
              say: (text) => toast(text),
              failed: toastError,
            }),
        c.wrap.of(p.prefs.wrap ? EditorView.lineWrapping : []),
        c.font.of(EditorView.theme({ '&': { fontSize: `${p.prefs.fontSize}px` } })),
        c.ro.of([EditorState.readOnly.of(p.readOnly), EditorView.editable.of(!p.readOnly)]),
        c.spelling.of(spellingOf(p.spelling)),
        EditorView.contentAttributes.of({
          autocorrect: 'off',
          autocapitalize: 'off',
          'aria-label': `Editor for ${p.path}`,
          'aria-describedby': 'leave-text',
        }),
        baseTheme,
        watchWidth,
        clearOfBar,
        headingNumbers,
        errorField,
        EditorView.domEventHandlers({
          blur: (_e, v) => {
            setTimeout(() => !v.hasFocus && viewRef.current === v && v.dispatch({ effects: leftText.of(null) }), 0);
          },
        }),
        p.readOnly
          ? []
          : selectionTools(() => [
              { label: 'Comment', run: () => propsRef.current.onComment() },
              ...(propsRef.current.onAssist ? [{ label: 'Rewrite', run: () => propsRef.current.onAssist!() }] : []),
            ]),
        ViewPlugin.fromClass(
          class {
            update(u: ViewUpdate) {
              if (u.selectionSet || u.docChanged) {
                const head = u.state.selection.main.head;
                const line = u.state.doc.lineAt(head);
                propsRef.current.onCursor(line.number, head - line.from);
              }
              if (u.docChanged) propsRef.current.onText(u.state.doc.toString(), false);
            }
          },
        ),
        // Last, so that a mark is drawn around suggestions and cursors as it was before.
        cardsStay,
      ];
      view = new EditorView({ state: EditorState.create({ doc: ytext.toString(), extensions }), parent: host.current! });
      viewRef.current = view;
      setTimeout(() => remeasure.current(), 150);
      void document.fonts?.ready.then(() => setTimeout(() => remeasure.current(), 0));
      // Lets the automated UI tests drive the editor; unused in normal use.
      if ((window as unknown as { __oolTest?: boolean }).__oolTest) (window as unknown as { __oolView?: EditorView }).__oolView = view;
      setLoading(false);
      propsRef.current.onText(ytext.toString(), true);
      const last = places.get(place);
      if (last && Math.max(last.anchor, last.head) <= ytext.length)
        view.dispatch({ selection: { anchor: last.anchor, head: last.head }, effects: EditorView.scrollIntoView(last.top, { y: 'start', yMargin: 0 }) });
      else propsRef.current.onCursor(1, 0);
      // Nothing else has the focus. Whoever asked for the text gives it the focus themselves.
      if (!document.activeElement || document.activeElement === document.body) view.focus();
    })();

    return () => {
      disposed = true;
      propsRef.current.onStatus(true);
      if (view) {
        const { anchor, head } = view.state.selection.main;
        places.set(place, { anchor, head, top: view.lineBlockAtHeight(view.scrollDOM.scrollTop).from });
        viewRef.current = null;
        view.destroy();
      }
      undo?.destroy();
      // What was typed without a connection waits there until it has reached the server.
      if (yref.current && text) text.leave();
      yref.current = null;
    };
  }, [props.projectId, props.path, reopen]);

  // Preferences.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const c = compartments.current;
    view.dispatch({
      effects: [
        c.font.reconfigure(EditorView.theme({ '&': { fontSize: `${props.prefs.fontSize}px` } })),
        c.vim.reconfigure(props.prefs.vim ? vim() : []),
        c.wrap.reconfigure(props.prefs.wrap ? EditorView.lineWrapping : []),
        c.ro.reconfigure([EditorState.readOnly.of(props.readOnly), EditorView.editable.of(!props.readOnly)]),
      ],
    });
  }, [props.prefs.fontSize, props.prefs.vim, props.prefs.wrap, props.readOnly, loading]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.current.spelling.reconfigure(spellingOf(props.spelling)) });
  }, [props.spelling, loading]);

  // The visual editor and its math renderer load only when someone turns them on.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const c = compartments.current.visual;
    if (!props.visual) {
      view.dispatch({ effects: c.reconfigure([]) });
      const t = setTimeout(() => remeasure.current(), 60);
      return () => clearTimeout(t);
    }
    let off = false;
    void import('./visual').then(({ visualMode }) => {
      if (off || viewRef.current !== view) return;
      const s = view.state;
      const start = s.doc.toString().indexOf('\\begin{document}');
      view.dispatch({
        effects: c.reconfigure(
          visualMode({
            projectId: props.projectId,
            files: () => propsRef.current.files(),
            symbols: () => propsRef.current.symbols.get(),
            undo: () => yref.current?.undo,
            say: (text) => toast(text),
            rename: (kind, name, to) => propsRef.current.writing.rename({ kind, name }, to),
          }),
        ),
        // The cursor starts in the first line of text, below the folded setup.
        ...(start >= 0 && s.selection.main.head < start + 16 ? { selection: { anchor: firstText(s.doc.toString(), start + 16) } } : {}),
      });
      setTimeout(() => remeasure.current(), 60);
    });
    return () => {
      off = true;
    };
  }, [props.visual, loading, props.projectId]);

  useEffect(() => {
    // The visual editor draws every formula in place already.
    const on = props.prefs.formulas !== false && !props.visual && !props.readOnly;
    viewRef.current?.dispatch({ effects: compartments.current.preview.reconfigure(on ? mathPreview() : []) });
  }, [props.prefs.formulas, props.visual, props.readOnly, loading]);

  useEffect(() => {
    const on = props.prefs.check !== false && /\.(tex|ltx)$/i.test(props.path);
    viewRef.current?.dispatch({ effects: compartments.current.checks.reconfigure(on ? typingChecks(() => propsRef.current.writing, props.path) : []) });
  }, [props.prefs.check, props.path, loading]);

  const checking = !!props.prose && /\.(tex|ltx)$/i.test(props.path);
  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.current.prose.reconfigure(checking ? proseMarks(() => propsRef.current.prose, props.path) : []) });
  }, [checking, props.path, loading]);
  // Someone added a word, or put a mark away.
  useEffect(() => {
    viewRef.current?.dispatch({ effects: refreshProse.of(null) });
  }, [props.prose?.version]);

  // Compile errors and warnings for this file, shown in the gutter.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const diags: Diagnostic[] = [];
    for (const e of props.entries) {
      if (e.file !== props.path || !e.line || e.line > view.state.doc.lines) continue;
      const line = view.state.doc.line(e.line);
      // TeX names the command it does not know, so the mark can go on that word instead of the whole line.
      const word = /^(\\[A-Za-z@]+) /.exec(e.hint ?? '')?.[1];
      const at = word ? line.text.search(new RegExp(`\\${word}(?![A-Za-z@])`)) : -1;
      diags.push({
        from: at >= 0 ? line.from + at : line.from,
        to: at >= 0 ? line.from + at + word!.length : line.to,
        severity: e.severity === 'error' ? 'error' : e.severity === 'warning' ? 'warning' : 'info',
        message: e.message + (e.hint ? `\n${e.hint}` : ''),
        source: 'compile',
      });
    }
    view.dispatch(replaceDiagnostics(view.state, 'compile', diags));
    // One note per line: the first error on it is the one that matters.
    const notes = new Map<number, string>();
    for (const e of props.entries)
      if (e.severity === 'error' && e.file === props.path && e.line && e.line <= view.state.doc.lines && !notes.has(e.line))
        notes.set(e.line, /^Undefined control sequence/.test(e.message) && e.hint ? e.hint : plain(e));
    view.dispatch({ effects: setErrors.of([...notes].map(([line, text]) => ({ line, text }))) });
  }, [props.entries, props.path, loading]);

  // The numbers of the headings, for the visual editor. The contents are made anew after every key, and mostly say the same.
  const numbers = props.visual ? JSON.stringify(numbersIn(props.outline, props.path)) : '[]';
  useEffect(() => {
    viewRef.current?.dispatch({ effects: setNumbers.of(JSON.parse(numbers)) });
  }, [numbers, loading]);

  // Where the comments on this file stand, and the one that is being written.
  useEffect(() => {
    const view = viewRef.current;
    const y = yref.current;
    if (!view || !y) return;
    const place = (id: string, kind: Anchor['kind'], anchor: string): Anchor => {
      // Words that are gone altogether leave their comment at the top.
      const r = decodeAnchor(y.ydoc, anchor);
      return { id, kind, from: r?.from ?? 0, to: r?.to ?? 0 };
    };
    const threads = props.comments.filter((c) => c.file === props.path && c.threadId === c.id && !c.resolved).map((c) => place(c.id, 'comment', c.anchor));
    const list = props.draft ? [...threads, place('draft', 'draft', props.draft)] : threads;
    view.dispatch({ effects: setAnchors.of({ kinds: ['comment', 'draft'], list }) });
  }, [props.comments, props.path, props.draft, loading]);
  useEffect(() => {
    viewRef.current?.dispatch({ effects: setActive.of(props.activeNote) });
  }, [props.activeNote, loading]);

  return (
    <div className="code-editor" ref={host}>
      {loading && (
        <div className="editor-loading" role="status">
          <Spinner /> Opening {props.path}
        </div>
      )}
      <span id="leave-text" hidden>
        Press Escape, then Tab to leave the text.
      </span>
      {margin && createPortal(props.notes(margin), margin.dom)}
    </div>
  );
});
