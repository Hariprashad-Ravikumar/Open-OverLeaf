import { useCallback, useEffect, useId, useState } from 'react';
import { dayOf, sayOutcome, type Decided, type Outcome } from '../../../../shared/outcome';
import { asTyped } from '../../../../shared/typed';
import type { WaitingItem } from '../../../../shared/waiting';
import { ApiError, get, post, timeAgo } from '../../api';
import { MentionBox, MessageText, messageOf, NO_DRAFT } from '../../components/Mentions';
import { Icon, Modal, toast } from '../../components/ui';
import { useKept } from '../notes/kept';
import { clip, type Note, type NoteBox } from '../notes/model';
import type { NoteTools } from '../notes/NoteCard';

interface Reader {
  user?: { id?: string; name: string };
  name?: string;
  at: number;
  /** How many notes they left. */
  remarks?: number;
  body?: string;
}
const readerName = (r: Reader) => r.user?.name ?? r.name ?? 'Someone';

/** Who has read the paper. Null on a server that doesn't know. `version` asks again. */
export function useReaders(projectId: string, version: unknown): { readers: Reader[] | null; reload: () => void } {
  const [readers, setReaders] = useState<Reader[] | null>(null);
  const reload = useCallback(
    () =>
      void get<Reader[] | { readers?: Reader[] }>(`/api/projects/${projectId}/finished`).then(
        (l) => setReaders([...(Array.isArray(l) ? l : (l?.readers ?? []))].sort((a, b) => b.at - a.at)),
        (e) => e instanceof ApiError && e.status === 404 && setReaders(null),
      ),
    [projectId],
  );
  useEffect(reload, [reload, version]);
  return { readers, reload };
}

/** Whether there is anything new for the owner to hear, or for this person to have read, since they said they were done. */
export const newSince = (notes: Note[], meId: string, at: number) =>
  notes.some((n) => n.since || (n.user.id === meId && n.at > at) || n.replies?.some((r) => r.at > at));

/** Tells the owner that this person is through, with a last word if they like. */
export function Finished({
  projectId,
  tools,
  owner,
  notes,
  mine,
  onDone,
}: {
  projectId: string;
  tools: Pick<NoteTools, 'members' | 'meId'>;
  owner: string;
  notes: Note[];
  /** When they said so before. */
  mine: Reader | undefined;
  onDone: () => void;
}) {
  const [asking, setAsking] = useState(false);
  if (mine && !newSince(notes, tools.meId, mine.at))
    return (
      <span className="muted small read-by" title={`You told ${owner} ${timeAgo(mine.at)}`}>
        You finished on {dayOf(mine.at)}
      </span>
    );
  return (
    <>
      <button
        className="small"
        onClick={() => setAsking(true)}
        title={mine ? `You told ${owner} on ${dayOf(mine.at)}. There is something new since.` : undefined}
      >
        {mine ? "I'm done again" : `Tell ${owner} I'm done`}
      </button>
      {asking && <DoneDialog projectId={projectId} tools={tools} owner={owner} onClose={() => setAsking(false)} onDone={onDone} />}
    </>
  );
}

function DoneDialog({
  projectId,
  tools,
  owner,
  onClose,
  onDone,
}: {
  projectId: string;
  tools: Pick<NoteTools, 'members' | 'meId'>;
  owner: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [text, setText] = useKept(`done.${projectId}`, NO_DRAFT, (d) => !d.text.trim());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const send = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const body = messageOf(text, tools.members);
      await post(`/api/projects/${projectId}/finished`, body ? { body } : {});
      setText(NO_DRAFT);
      toast(`${owner} will see that you have read the paper. They hear of it when they next open the app.`, 'success', 7000);
      onDone();
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Tell ${owner} you're done`}
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose}>Not yet</button>
          <button className="primary" disabled={busy} onClick={() => void send()}>
            Tell {owner}
          </button>
        </>
      }
    >
      <p>{owner} sees that you have read the paper and how many notes you left. You can go on reading and commenting afterwards.</p>
      <div className="done-words">
        <span className="small" aria-hidden>
          A closing message, if you like
        </span>
        <MentionBox
          rows={3}
          value={text}
          onChange={setText}
          people={tools.members}
          meId={tools.meId}
          label="A closing message, if you like"
          placeholder=""
          sendOn="mod-enter"
          onSend={() => void send()}
        />
      </div>
      {error && (
        <p className="note-error" role="alert">
          <Icon name="alert" size={14} /> {error}
        </p>
      )}
    </Modal>
  );
}

/** For the owner: who has read the paper, when, and what they said. */
export function WhoRead({ readers, tools }: { readers: Reader[]; tools: Pick<NoteTools, 'members' | 'meId'> }) {
  const [all, setAll] = useState(false);
  const [last] = readers;
  if (!last) return null;
  return (
    <>
      <button className="small ghost read-by" onClick={() => setAll(true)} title="Who has read it">
        {readerName(last)} has read it, {timeAgo(last.at)}
        {readers.length > 1 && `, and ${readers.length - 1} more`}
      </button>
      {all && (
        <Modal title="Who has read it" onClose={() => setAll(false)}>
          <ul className="readers">
            {readers.map((r) => (
              <li key={r.user?.id ?? readerName(r)}>
                <b>{readerName(r)}</b>{' '}
                <span className="muted small">
                  {timeAgo(r.at)}
                  {!!r.remarks && `, left ${r.remarks === 1 ? '1 note' : `${r.remarks} notes`}`}
                </span>
                {r.body && <MessageText body={r.body} people={tools.members} meId={tools.meId} />}
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </>
  );
}

/** What became of this person's notes. It asks again when the notes change. */
export function useOutcome(projectId: string, notes: Note[]): Outcome | null {
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  useEffect(() => {
    if (__BROWSER_EDITION__) return;
    const t = setTimeout(
      () =>
        get<Outcome>(`/api/projects/${projectId}/outcome`).then(
          (o) => setOutcome(o?.comments && o.suggestions ? o : null),
          () => {},
        ),
      300,
    );
    return () => clearTimeout(t);
  }, [projectId, notes]);
  return outcome;
}

/** The news is told, so it leaves the list of what waits. */
const heard = (projectId: string) =>
  void get<{ items: WaitingItem[] }>('/api/waiting').then(
    ({ items }) =>
      Promise.all(
        items
          .filter((i) => i.project.id === projectId && ['resolved', 'accepted', 'rejected'].includes(i.kind))
          .map((i) => post(`/api/waiting/${i.id}/open`).catch(() => {})),
      ),
    () => {},
  );

/** Goes to the words of a suggestion that was decided. Those that were taken out are nowhere. */
const wordsOf = (d: Decided) => (d.accepted ? d.inserted : d.deleted).replace(/\s+/g, ' ').trim();
async function find(projectId: string, d: Decided, onShow: (page: number, y: number) => void) {
  const at = await get<NoteBox | null>(`/api/projects/${projectId}/place?${new URLSearchParams({ file: d.file, quote: wordsOf(d) })}`).catch(() => null);
  if (at) onShow(at.page, at.v - at.height);
  else toast('These words are not on the pages any more.');
}

/** Above the pages: what happened to the notes that this person left, and to the text, since they read the paper. */
export function OutcomeLine({
  projectId,
  outcome,
  open,
  onOpen,
  onShow,
  since,
  onChanges,
}: {
  projectId: string;
  outcome: Outcome;
  open: boolean;
  onOpen: (on: boolean) => void;
  onShow: (page: number, y: number) => void;
  /** Set when the text has changed since they read it, at that time. */
  since: number | null;
  onChanges: () => void;
}) {
  const list = useId();
  const notes = sayOutcome(outcome);
  const says = notes ?? (since ? `The text has changed since you read it on ${dayOf(since)}.` : null);
  const { decided, deleted = [] } = outcome;
  const some = decided.length + deleted.length > 0;
  useEffect(() => {
    if (open && notes) heard(projectId);
  }, [open, !!notes]);
  if (!says) return null;
  return (
    <div className="read-outcome">
      <p>
        {says}{' '}
        {notes && (
          <button className="link" aria-expanded={open} aria-controls={some ? list : undefined} onClick={() => onOpen(!open)}>
            {open ? 'Hide them' : 'Show them'}
          </button>
        )}{' '}
        {since && (
          <button className="link" onClick={onChanges}>
            See what changed
          </button>
        )}
      </p>
      {open && some && (
        <ul id={list}>
          {deleted.map((d) => (
            <li key={d.id}>
              Deleted{d.quote && ` on “${clip(d.quote, 40)}”`}: {clip(d.body, 160)}{' '}
              <span className="muted small">
                {d.by}, {timeAgo(d.at)}
              </span>
            </li>
          ))}
          {decided.map((d) => (
            <li key={d.id}>
              <span className={d.accepted ? 'accepted' : 'rejected'}>{d.accepted ? 'Accepted' : 'Rejected'}</span>{' '}
              <span className="note-change">
                {d.deleted && (
                  <del>
                    <span className="visually-hidden">Take out: </span>
                    {clip(asTyped(d.deleted), 80)}
                  </del>
                )}{' '}
                {d.inserted && (
                  <ins>
                    <span className="visually-hidden">Put in: </span>
                    {clip(asTyped(d.inserted), 80)}
                  </ins>
                )}
              </span>{' '}
              <span className="muted small">
                {d.by}, {timeAgo(d.at)}
              </span>{' '}
              {wordsOf(d).length > 3 && (
                <button
                  className="link small"
                  aria-label={`Show “${clip(asTyped(wordsOf(d)), 40)}” on the page`}
                  onClick={() => void find(projectId, d, onShow)}
                >
                  Show it
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
