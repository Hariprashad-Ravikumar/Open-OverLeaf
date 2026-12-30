import { StateEffect, StateField, type Range, type Text } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';
import type { OutlineEntry } from './outline';

/** The numbers that the contents have, on the headings of the open file. The visual editor shows them. */
export const setNumbers = StateEffect.define<{ line: number; number: string }[]>();

const HEADING = /\\(part|chapter|(sub)*section|paragraph)\b/;

function draw(doc: Text, list: { line: number; number: string }[]): DecorationSet {
  const marks: Range<Decoration>[] = [];
  for (const { line, number } of list) {
    // The contents follow after a pause in the typing, and the line may be another one by now.
    if (line < 1 || line > doc.lines) continue;
    const at = doc.line(line);
    if (HEADING.test(at.text)) marks.push(Decoration.line({ attributes: { 'data-number': number } }).range(at.from));
  }
  return Decoration.set(marks, true);
}

export const headingNumbers = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    for (const e of tr.effects) if (e.is(setNumbers)) return draw(tr.state.doc, e.value);
    return tr.docChanged ? marks.map(tr.changes) : marks;
  },
  provide: (f) => EditorView.decorations.from(f),
});

export const numbersIn = (outline: OutlineEntry[], file: string) =>
  outline.flatMap((o) => (o.kind === 'section' && o.file === file && o.number ? [{ line: o.line, number: o.number }] : []));
