import { useSyncExternalStore } from 'react';
import { Icon } from '../../components/ui';
import type { NoteMargin } from './margin';
import { noteLabel, noteSays, type Note } from './model';
import { NewNote, NoteCard, NoteLine, type NoteTools } from './NoteCard';
import { Stack } from './Placed';
import { groups } from './stack';

/** Room for the link above the notes. */
const HEAD = 36;

interface Item {
  id: string;
  want: number;
  /** Null for the one that is being written. */
  note: Note | null;
}

export interface MarginNotes {
  notes: Note[];
  tools: NoteTools;
  active: string | null;
  /** Not zero when the open note takes the focus. It counts up each time. */
  focus: number;
  onActive: (id: string | null, focus?: boolean) => void;
  /** Back into the text. */
  onLeave: () => void;
  onAll: () => void;
  draft: { quote: string } | null;
  drafting: boolean;
  onDraft: (body: string) => void;
  onDropDraft: () => void;
  /** Phones show an open note at the bottom of the screen instead. */
  phone: boolean;
}

/** The notes of the open file beside their lines. Without room it is a column of small marks. */
export function NotesMargin({
  margin,
  notes,
  tools,
  active,
  focus,
  onActive,
  onLeave,
  onAll,
  draft,
  drafting,
  onDraft,
  onDropDraft,
  phone,
}: MarginNotes & { margin: NoteMargin }) {
  const { layout, wants } = useSyncExternalStore(margin.watch, () => margin.state);
  if (layout === 'none') return null;
  const byId = new Map(notes.map((n) => [n.id, n]));
  // One that was just decided on can still have its place.
  const items = wants.flatMap(({ id, want }): Item[] => {
    const note = byId.get(id) ?? null;
    return note || (id === 'draft' && draft) ? [{ id, want, note }] : [];
  });
  const at = draft ? 'draft' : active;
  const card = (id: string, note: Note | null) =>
    note ? (
      <NoteCard
        key={id}
        note={note}
        tools={tools}
        active
        focus={focus}
        onClose={() => {
          onActive(null);
          onLeave();
        }}
      />
    ) : (
      <NewNote key="draft" tools={tools} busy={drafting} onSend={onDraft} onCancel={onDropDraft} />
    );

  if (layout === 'wide')
    return (
      <>
        <button className="all-notes link small" data-rail="review" onClick={onAll}>
          All notes
        </button>
        <Stack items={items.map((i) => ({ ...i, want: Math.max(i.want, HEAD) }))} active={at} label="Notes in this file">
          {({ id, note }) => (note && id !== at ? <NoteLine note={note} onOpen={() => onActive(id, true)} /> : card(id, note))}
        </Stack>
      </>
    );

  const open = phone ? undefined : items.find((i) => i.id === at);
  return (
    <>
      <ol className="note-marks" aria-label="Notes in this file">
        {groups(items).map((g) => {
          const now = g.some((i) => i.id === at);
          const [{ id, note, want }] = g;
          const next = () => g[(g.findIndex((i) => i.id === at) + 1) % g.length].id;
          return (
            <li key={id} style={{ top: want }}>
              <button
                className={`note-mark ${note?.kind ?? 'comment'} ${now ? 'on' : ''}`}
                aria-expanded={now}
                aria-label={g.length > 1 ? `${g.length} notes here` : note ? noteSays(note) : 'New comment'}
                title={g.length > 1 ? `${g.length} notes` : note ? noteLabel(note) : 'New comment'}
                onClick={() => onActive(now && g.length === 1 ? null : next(), true)}
              >
                {g.length > 1 ? g.length : <Icon name={note?.kind === 'suggestion' ? 'edit' : 'comment'} size={14} />}
              </button>
            </li>
          );
        })}
      </ol>
      {open && (
        <div className="note-pop" style={{ top: open.want + 28 }}>
          {card(open.id, open.note)}
        </div>
      )}
    </>
  );
}
