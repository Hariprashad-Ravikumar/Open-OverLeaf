import { useEffect, useId, useRef, useState } from 'react';
import { timeAgo, type Member } from '../../api';
import { MentionBox, MessageText, messageOf, NO_DRAFT } from '../../components/Mentions';
import { askFirst, Icon } from '../../components/ui';
import { changeName, clip, noteAbout, noteLabel, start, type Note } from './model';

/** What this person may do with notes, and how it is done. */
export interface NoteTools {
  members: Member[];
  meId: string;
  isOwner: boolean;
  /** Editors decide on suggestions. Reviewers can take back their own. */
  canDecide: boolean;
  canResolve: boolean;
  settle: (n: Note, accept: boolean) => void;
  /** Answers whether it was sent. */
  reply: (n: Note, body: string) => Promise<boolean>;
  resolve: (n: Note, on: boolean) => void;
  /** Takes one message out, or the whole thread when it is the first. */
  remove: (messageId: string) => void;
}

const first = (name: string) => name.trim().split(/\s+/)[0] || 'someone';

/** What a suggestion takes out and puts in. */
export function ChangeText({ note, short }: { note: Note; short?: boolean }) {
  return (
    <span className="note-change">
      {note.deleted && (
        <del>
          <span className="visually-hidden">Take out: </span>
          {short && note.inserted ? start(clip(note.deleted), 16) : clip(note.deleted)}
        </del>
      )}{' '}
      {note.inserted && (
        <ins>
          <span className="visually-hidden">Put in: </span>
          {clip(note.inserted)}
        </ins>
      )}
    </span>
  );
}

/** The start of a note, for those that are not open. */
export function NoteLine({ note, onOpen }: { note: Note; onOpen: () => void }) {
  return (
    <button className={`note-line ${note.kind}`} aria-expanded={false} data-note={note.id} onClick={onOpen}>
      <span>
        <span className="visually-hidden">{note.kind === 'suggestion' ? 'Suggestion' : 'Comment'} by </span>
        <b>{first(note.user.name)}</b> {note.kind === 'suggestion' ? <ChangeText note={note} short /> : clip(note.body ?? '', 90)}
        {noteAbout(note) && <span className="visually-hidden">, {noteAbout(note)}</span>}
      </span>
    </button>
  );
}

interface Props {
  note: Note;
  tools: NoteTools;
  /** The one that is being looked at. It has room for an answer. */
  active: boolean;
  /** Says where the note is, for lists. */
  place?: string;
  /** Shows the words the comment is about, for places where they are not beside it. */
  quoted?: boolean;
  /** Makes it the open one, where it stands. */
  onOpen?: () => void;
  /** Goes to the words, for lists. Only the place and a click on the card do that: an answer is written where the card is. */
  onShow?: () => void;
  /** Escape, or the button that closes it. */
  onClose?: () => void;
  /** Takes the focus each time this changes to something else than zero. */
  focus?: number;
}

/** A comment with its answers, or a suggestion with what can be done about it. */
export function NoteCard({ note, tools, active, place, quoted, onOpen, onShow, onClose, focus }: Props) {
  const card = useRef<HTMLElement>(null);
  /** What the note is about, which others see from where it stands. */
  const about = useId();
  const [answering, setAnswering] = useState(false);
  const [text, setText] = useState(NO_DRAFT);
  const { members, meId } = tools;
  const mine = note.user.id === meId;
  const change = note.kind === 'suggestion' ? changeName(note) : '';
  const mayDrop = (user: string) => user === meId || tools.isOwner;
  useEffect(() => {
    if (focus) card.current?.focus({ preventScroll: true });
  }, [focus, note.id]);
  useEffect(() => {
    if (!active) setAnswering(false);
  }, [active]);
  /** The field goes, and the focus goes back to the card and not to the top of the page. */
  const stopAnswering = () => {
    setAnswering(false);
    card.current?.focus({ preventScroll: true });
  };

  const send = async () => {
    const body = messageOf(text, members);
    if (!body || !(await tools.reply(note, body))) return;
    setText(NO_DRAFT);
    stopAnswering();
  };
  const drop = async (id: string) => {
    if (id !== note.id || !note.replies?.length || (await askFirst({ title: 'Delete the whole thread?', action: 'Delete', danger: true }))) tools.remove(id);
  };
  const fresh = note.since && (
    <span className="note-new" title="Came after you last said you had read the paper">
      New
    </span>
  );
  const message = (m: { id: string; user: Note['user']; at: number; body?: string; names?: Record<string, string> }) => (
    <div key={m.id} className="note-message">
      <div className="note-head">
        <b>{m.user.name}</b> <span className="muted small">{timeAgo(m.at)}</span>
        {m.id === note.id && fresh}
        {mayDrop(m.user.id) && (
          <button className="icon-btn tiny" onClick={() => void drop(m.id)} title="Delete" aria-label={`Delete what ${m.user.name} wrote`}>
            <Icon name="trash" size={13} />
          </button>
        )}
      </div>
      <MessageText body={m.body ?? ''} names={m.names} people={members} meId={meId} />
    </div>
  );

  return (
    <article
      ref={card}
      className={`note-card ${note.kind} ${active ? 'active' : ''} ${note.resolved ? 'resolved' : ''}`}
      aria-label={noteLabel(note)}
      aria-describedby={about}
      data-note={note.id}
      tabIndex={-1}
      onClick={(e) => !active && !(e.target as HTMLElement).closest('button, a, .note-answer') && (onShow ?? onOpen)?.()}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented || !(answering || onClose)) return;
        e.preventDefault();
        e.stopPropagation();
        if (answering) stopAnswering();
        else onClose!();
      }}
    >
      {place && (
        <button className="note-place link small" onClick={onShow} title="Show it in the text">
          {place}
        </button>
      )}
      {note.kind === 'suggestion' ? (
        <>
          <div className="note-head">
            <b>{note.user.name}</b> <span className="muted small">{timeAgo(note.at)}</span>
            {fresh}
          </div>
          <div id={about}>
            <ChangeText note={note} />
          </div>
        </>
      ) : (
        <>
          {quoted && note.quote ? (
            <blockquote id={about}>{note.quote}</blockquote>
          ) : (
            <span id={about} className="visually-hidden">
              {noteAbout(note)}
            </span>
          )}
          {message({ ...note, body: note.body })}
          {note.replies?.map(message)}
        </>
      )}
      {answering && (
        <div className="note-answer">
          <MentionBox
            autoFocus
            rows={2}
            value={text}
            onChange={setText}
            people={members}
            meId={meId}
            label={`Reply to ${note.user.name}`}
            placeholder="Reply"
            sendOn="enter"
            onSend={() => void send()}
          />
        </div>
      )}
      <div className="note-actions" hidden={note.kind === 'suggestion' && !tools.canDecide && !mine}>
        {note.kind === 'suggestion' ? (
          <>
            {tools.canDecide && (
              <button className="small ghost accept" aria-label={`Accept ${change}`} onClick={() => tools.settle(note, true)}>
                Accept
              </button>
            )}
            {(tools.canDecide || mine) && (
              <button
                className="small ghost"
                aria-label={tools.canDecide ? `Reject ${change}` : `Take back your ${change.split(' ').pop()}`}
                onClick={() => tools.settle(note, false)}
              >
                {tools.canDecide ? 'Reject' : 'Take back'}
              </button>
            )}
          </>
        ) : answering ? (
          <>
            <button className="small" disabled={!text.text.trim()} onClick={() => void send()}>
              Send
            </button>
            <button className="small ghost" onClick={stopAnswering}>
              Cancel
            </button>
          </>
        ) : (
          <>
            <button className="small ghost" aria-label={`Reply to ${note.user.name}`} onClick={() => (onOpen?.(), setAnswering(true))}>
              Reply
            </button>
            {tools.canResolve && (
              <button
                className="small ghost"
                aria-label={`${note.resolved ? 'Reopen' : 'Resolve'} ${first(note.user.name)}'s comment`}
                onClick={() => tools.resolve(note, !note.resolved)}
              >
                {note.resolved ? 'Reopen' : 'Resolve'}
              </button>
            )}
          </>
        )}
      </div>
    </article>
  );
}

/** A comment that is being written, beside its words. */
export function NewNote({
  quote,
  tools,
  busy,
  onSend,
  onCancel,
}: {
  quote?: string;
  tools: Pick<NoteTools, 'members' | 'meId'>;
  busy?: boolean;
  onSend: (body: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(NO_DRAFT);
  const send = () => {
    const body = messageOf(text, tools.members);
    if (body && !busy) onSend(body);
  };
  return (
    <section
      className="note-card comment active new"
      aria-label="New comment"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }}
    >
      {quote && <blockquote>{quote}</blockquote>}
      <MentionBox
        autoFocus
        rows={3}
        value={text}
        onChange={setText}
        people={tools.members}
        meId={tools.meId}
        label="Your comment"
        placeholder={tools.members.length > 1 ? 'Write a comment, @ to mention' : 'Write a comment'}
        sendOn="mod-enter"
        onSend={send}
      />
      <div className="note-actions">
        <button className="small" disabled={busy || !text.text.trim()} onClick={send}>
          Add comment
        </button>
        <button className="small ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}
