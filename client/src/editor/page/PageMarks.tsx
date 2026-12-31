import { useMemo } from 'react';
import { noteLabel, type Note } from '../notes/model';
import { noteBox } from './geometry';
import { markWords } from './layer';
import type { Laid } from './Page';

interface Props {
  page: number;
  scale: number;
  laid: Laid | null;
  notes: Note[];
  active: string | null;
  onActive: (id: string) => void;
  /** The words, or the point, that someone is writing about right now. They stay marked although they are no longer selected. */
  draft?: Chosen | null;
}
export interface Chosen {
  kind: 'comment' | 'insert';
  x: number;
  y: number;
  bottom?: number;
  quote?: string;
}

const onThis = (n: Note, page: number) => n.boxes!.filter((b) => b.page === page);
const PIN = 13;
const pinAt = (p: { x: number; y: number }, scale: number) => ({ left: p.x * scale - PIN / 2, top: p.y * scale - PIN / 2, width: PIN, height: PIN });
const kindOf = (n: Note) => (n.kind === 'comment' ? 'comment' : n.inserted ? 'insert' : 'delete');

/** The words of each note on one page: green under what was put in, red where something goes, ochre for a comment. */
export function PageMarks({ page, scale, laid, notes, active, onActive, draft }: Props) {
  const mine = useMemo(() => notes.filter((n) => noteBox(n)?.page === page), [notes, page]);
  const marks = useMemo(
    // Before the page has its text there is no telling where the words are.
    () =>
      laid ? mine.map((note) => ({ note, rects: note.words && !note.spot ? markWords(laid.text, note.words, onThis(note, page), scale, laid.el) : [] })) : [],
    [mine, laid, scale, page],
  );
  const chosen = useMemo(() => {
    if (!draft) return [];
    const { x, y, bottom = y, quote } = draft;
    // Its lines, from the middle of the first one to the end of the last.
    return laid && quote ? markWords(laid.text, quote, [{ page, h: 0, v: bottom, width: 1e4, height: bottom - y + 10 }], scale, laid.el) : [];
  }, [draft?.quote, draft?.y, laid, scale]);
  return (
    <>
      {draft && !draft.quote && <span className="page-mark pin comment on" style={pinAt(draft, scale)} aria-hidden />}
      {chosen.map((r, i) => (
        <span key={i} className={`page-mark ${draft!.kind} on`} style={r} aria-hidden />
      ))}
      {marks.map(({ note, rects }) => {
        const b = note.boxes![0];
        const found = rects.length > 0 || !!note.spot;
        // Words that can't be told apart on the page get a line beside them.
        const places = note.spot
          ? [pinAt(note.spot, scale)]
          : found
            ? rects
            : [{ left: Math.max(4, b.h * scale - 12), top: (b.v - b.height) * scale, width: 4, height: Math.max(12, b.height * scale) }];
        return places.map((r, i) => (
          <button
            key={`${note.id}${i}`}
            data-mark={note.id}
            className={`page-mark ${kindOf(note)} ${note.spot ? 'pin' : found ? '' : 'beside'} ${note.id === active ? 'on' : ''}`}
            style={r}
            // The pointer goes through to the words, and Page finds the note that was clicked. This button is for the keyboard,
            // where one stop for each note is enough, and the note itself says who and what.
            tabIndex={i ? -1 : 0}
            aria-hidden={i > 0}
            aria-label={`${noteLabel(note)}. Show it`}
            onClick={() => onActive(note.id)}
          />
        ));
      })}
    </>
  );
}
