import { snippet } from '@codemirror/autocomplete';
import { Prec, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { getCM } from '@replit/codemirror-vim';
import { matching, template, type Abbreviation } from './abbreviations';
import { inMath } from './mathat';

/** Turns a person's own short words into LaTeX: with Tab, or as soon as they are typed. */
export function abbreviations(list: () => Abbreviation[], step: () => void): Extension {
  const expand = (view: EditorView, auto: boolean): boolean => {
    const { state } = view;
    const { main } = state.selection;
    if (state.readOnly || !main.empty || state.selection.ranges.length > 1 || !list().length) return false;
    // In Vim's normal mode keys are commands.
    const vim = getCM(view)?.state.vim;
    if (vim && !vim.insertMode) return false;
    const line = state.doc.lineAt(main.head);
    const hit = matching(list(), line.text.slice(0, main.head - line.from), auto, () => inMath(state.sliceDoc(Math.max(0, main.head - 6000), main.head)));
    if (!hit) return false;
    // One undo brings back what was typed.
    step();
    snippet(template(hit.text))(view, null, main.head - hit.key.length, main.head);
    step();
    return true;
  };
  return [
    // Before the Tab that goes to the next place in a snippet, so that one can stand in another.
    Prec.highest(keymap.of([{ key: 'Tab', run: (view) => expand(view, false) }])),
    EditorView.updateListener.of((u) => {
      if (!u.docChanged || !u.transactions.some((t) => t.isUserEvent('input.type')) || !list().some((a) => a.on && a.auto)) return;
      setTimeout(() => u.view.dom.isConnected && u.view.state.doc === u.state.doc && expand(u.view, true), 0);
    }),
  ];
}
