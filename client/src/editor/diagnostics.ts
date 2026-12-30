import { forEachDiagnostic, linter, setDiagnostics, setDiagnosticsEffect, type Diagnostic } from '@codemirror/lint';
import type { EditorState, Extension, Transaction } from '@codemirror/state';

/** Who made a mark: the checks while someone types, the compile, or the writing checker. */
export type Source = 'check' | 'compile' | 'prose';

/** Puts new marks in place of the ones from the same source, and leaves the others where they are now. */
export function replaceDiagnostics(state: EditorState, source: Source, list: Diagnostic[]) {
  const rest: Diagnostic[] = [];
  forEachDiagnostic(state, (d, from, to) => {
    // A mark that has not moved stays the same one, so that its card stays open and its buttons go on working.
    if (d.source !== source) rest.push(d.from === from && d.to === to ? d : { ...d, from, to });
  });
  return setDiagnostics(state, [...rest, ...list]);
}

/** Whether the card of a mark has to close: not when other marks came and the ones it shows are still there. */
export function closesCard(tr: Transaction, from: number, to: number): boolean | null {
  const now = tr.effects.find((e) => e.is(setDiagnosticsEffect))?.value as readonly Diagnostic[] | undefined;
  if (!now || tr.docChanged) return null;
  let stays = true;
  forEachDiagnostic(tr.startState, (d, a, b) => {
    if (a <= to && b >= from && !now.includes(d)) stays = false;
  });
  return stays ? false : null;
}
export const cardsStay: Extension = linter(null, { hideOn: closesCard });
