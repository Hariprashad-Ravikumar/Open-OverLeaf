import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { findPeople, splitMentions, typedMention, writeMentions } from '../../../shared/people';
import type { Member } from '../api';
import { Avatar } from './ui';

/** A message while it is typed. Names stand in it as text; `picked` remembers who was chosen from the list. */
export interface Draft {
  text: string;
  picked: string[];
}
export const NO_DRAFT: Draft = { text: '', picked: [] };
/** The message as the server keeps it, with ids in place of the names. */
export const messageOf = (d: Draft, people: Member[]) => writeMentions(d.text, people, d.picked).trim();

/** A text field that offers the people of the project after an @. */
export function MentionBox({
  value,
  onChange,
  people,
  meId,
  label,
  placeholder,
  rows,
  autoFocus,
  sendOn,
  onSend,
}: {
  value: Draft;
  onChange: (d: Draft) => void;
  people: Member[];
  meId: string;
  label: string;
  placeholder: string;
  /** Without rows it is a field of one line. */
  rows?: number;
  autoFocus?: boolean;
  sendOn: 'enter' | 'mod-enter';
  onSend: () => void;
}) {
  const box = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  const caret = useRef<number | null>(null);
  const [asking, setAsking] = useState<{ from: number; query: string } | null>(null);
  const [at, setAt] = useState(0);
  const listId = useId();
  const found = asking
    ? findPeople(
        asking.query,
        people.filter((p) => p.id !== meId),
      )
    : [];
  const chosen = Math.min(at, found.length - 1);

  const look = () => {
    // A name was just put in and the field doesn't show it yet.
    if (caret.current !== null) return;
    const el = box.current!;
    const next = el.selectionStart === el.selectionEnd ? typedMention(el.value, el.selectionStart ?? 0) : null;
    if (next?.from !== asking?.from || next?.query !== asking?.query) setAt(0);
    setAsking(next);
  };
  const pick = (p: Member) => {
    const end = asking!.from + 1 + asking!.query.length;
    const after = value.text.slice(end);
    const before = `${value.text.slice(0, asking!.from)}@${p.name}${/^[\s.,;:!?)]/.test(after) ? '' : ' '}`;
    caret.current = before.length;
    onChange({ text: before + after, picked: [...value.picked, p.id] });
    setAsking(null);
    box.current!.focus();
  };
  // The cursor stays behind the name that was just put in.
  useLayoutEffect(() => {
    if (caret.current === null) return;
    box.current!.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [value]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (found.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setAt((chosen + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length);
        return;
      }
      if ((e.key === 'Enter' && !e.metaKey && !e.ctrlKey) || e.key === 'Tab') {
        e.preventDefault();
        pick(found[chosen]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setAsking(null);
        return;
      }
    }
    if (e.key === 'Enter' && (sendOn === 'enter' ? !e.shiftKey : e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (value.text.trim()) onSend();
    }
  };

  const props = {
    ref: box,
    value: value.text,
    placeholder,
    autoFocus,
    'aria-label': label,
    'aria-autocomplete': 'list' as const,
    'aria-controls': found.length ? listId : undefined,
    'aria-activedescendant': found.length ? `${listId}-${chosen}` : undefined,
    onChange: (e: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) => (onChange({ ...value, text: e.target.value }), look()),
    onSelect: look,
    onBlur: () => setAsking(null),
    onKeyDown,
  };
  return (
    <>
      {rows ? <textarea rows={rows} {...props} /> : <input className="small" autoComplete="off" {...props} />}
      <span className="visually-hidden" role="status">
        {found.length > 0 && `${found.length === 1 ? '1 person' : `${found.length} people`}. Use the arrow keys and Enter to pick one.`}
      </span>
      {found.length > 0 && <People id={listId} near={box.current!} people={found} chosen={chosen} onPick={pick} />}
    </>
  );
}

/** The list hangs on the page itself, because a narrow panel would cut it off. */
function People({ id, near, people, chosen, onPick }: { id: string; near: HTMLElement; people: Member[]; chosen: number; onPick: (p: Member) => void }) {
  const r = near.getBoundingClientRect();
  const width = Math.max(200, Math.min(r.width, 320));
  const left = Math.max(8, Math.min(r.left, innerWidth - width - 8));
  const up = r.top > innerHeight - r.bottom;
  return createPortal(
    <ul
      className="mention-list"
      id={id}
      role="listbox"
      aria-label="People to mention"
      style={{ left, width, ...(up ? { bottom: innerHeight - r.top + 4 } : { top: r.bottom + 4 }) }}
    >
      {people.map((p, i) => (
        <li
          key={p.id}
          id={`${id}-${i}`}
          role="option"
          aria-selected={i === chosen}
          // The field keeps the focus.
          onMouseDown={(e) => (e.preventDefault(), onPick(p))}
        >
          <Avatar name={p.name} color={p.color} size={20} /> <span>{p.name}</span>
          {p.username && <span className="muted small">@{p.username}</span>}
        </li>
      ))}
    </ul>,
    document.body,
  );
}

/** A message with the people it names marked. */
export function MessageText({ body, names, people, meId }: { body: string; names?: Record<string, string>; people: Member[]; meId: string }) {
  return (
    <div className="comment-body">
      {splitMentions(body).map((p, i) =>
        typeof p === 'string' ? (
          p
        ) : (
          <span key={i} className={`mention ${p.id === meId ? 'me' : ''}`}>
            @{people.find((m) => m.id === p.id)?.name ?? names?.[p.id] ?? 'someone'}
          </span>
        ),
      )}
    </div>
  );
}
