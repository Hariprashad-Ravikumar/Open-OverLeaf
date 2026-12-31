import { useState } from 'react';
import { splitMentions } from '../../../../shared/people';
import type { Member } from '../../api';
import { MentionBox, messageOf, type Draft } from '../../components/Mentions';

/** A message as its author typed it, with names in the place of ids. */
export function draftOf(body: string, people: Pick<Member, 'id' | 'name'>[], names?: Record<string, string>): Draft {
  const picked: string[] = [];
  const text = splitMentions(body)
    .map((p) => {
      if (typeof p === 'string') return p;
      const known = people.find((m) => m.id === p.id);
      if (known) picked.push(p.id);
      return `@${known?.name ?? names?.[p.id] ?? 'someone'}`;
    })
    .join('');
  return { text, picked };
}

/** One's own message, to correct it. */
export function EditMessage({
  body,
  names,
  people,
  meId,
  onSave,
  onClose,
}: {
  body: string;
  names?: Record<string, string>;
  people: Member[];
  meId: string;
  /** Answers whether it was saved. */
  onSave: (body: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [first] = useState(() => draftOf(body, people, names));
  const [text, setText] = useState(first);
  const [busy, setBusy] = useState(false);
  const changed = text.text !== first.text;
  const save = async () => {
    const next = messageOf(text, people);
    if (!next || busy) return;
    if (!changed) return onClose();
    setBusy(true);
    if (await onSave(next)) onClose();
    else setBusy(false);
  };
  return (
    <div
      className="note-answer"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        // Escape doesn't throw work away.
        if (!changed) onClose();
      }}
    >
      <MentionBox
        autoFocus
        rows={3}
        value={text}
        onChange={setText}
        people={people}
        meId={meId}
        label="Your comment"
        placeholder=""
        sendOn="mod-enter"
        onSend={() => void save()}
      />
      <div className="note-actions">
        <button className="small" disabled={busy || !changed || !text.text.trim()} onClick={() => void save()}>
          Save
        </button>
        <button className="small ghost" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}
