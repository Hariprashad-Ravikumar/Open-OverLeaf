import { useMemo } from 'react';
import { noteLabel, type Note } from '../notes/model';
import { markWords } from './layer';
import type { Laid } from './Page';

interface Props {
  page: number;
  scale: number;
  laid: Laid | null;
  notes: Note[];
  active: string | null;
  onActive: (id: string) => void;
}

const kindOf = (n: Note) => (n.kind === 'comment' ? 'comment' : n.inserted ? 'insert' : 'delete');

/** The words of each note on one page: green under what was put in, red where something goes, ochre for a remark. */
export function PageMarks({ page, scale, laid, notes, active, onActive }: Props) {
  const mine = useMemo(() => notes.filter((n) => n.boxes?.[0]?.page === page), [notes, page]);
  const marks = useMemo(
    () =>
      mine.map((note) => ({
        note,
        rects:
          laid && note.words
            ? markWords(
                laid.text,
                note.words,
                note.boxes!.filter((b) => b.page === page),
                scale,
                laid.el,
              )
            : [],
      })),
    [mine, laid, scale, page],
  );
  return (
    <>
      {marks.map(({ note, rects }) => {
        const b = note.boxes![0];
        const found = rects.length > 0;
        // Words that can't be told apart on the page get a line beside them.
        const places = found
          ? rects
          : [{ left: Math.max(4, b.h * scale - 12), top: (b.v - b.height) * scale, width: 4, height: Math.max(12, b.height * scale) }];
        return places.map((r, i) => (
          <button
            key={`${note.id}${i}`}
            className={`page-mark ${kindOf(note)} ${found ? '' : 'beside'} ${note.id === active ? 'on' : ''}`}
            style={r}
            // One stop for each note is enough on the keyboard, and the note itself says who and what.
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
