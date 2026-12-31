import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { api, ApiError, post, saveFile, type User } from '../api';
import { textsOf } from '../keep';
import { askFirst, askText, copyText, Icon, Menu, Modal, Spinner, toast, toastError, unlessBusy } from '../components/ui';
import { pointName, splitLetter, type NewPoint, type PointLink, type PointState, type ReplyPoint } from '../../../shared/reply';
import { isAnswered, progress, ReplyDesk, reviewersOf, sameLink, type Drawer } from './desk';
import { LinkPicker } from './LinkPicker';

interface Props {
  projectId: string;
  /** Goes up when someone changes a point. */
  version: number;
  readOnly: boolean;
  me: Me;
  onOpen: (file: string, line?: number) => void;
}
type Me = Pick<User, 'id' | 'name'>;

const STATE: Record<PointState, { label: string; icon: string }> = {
  todo: { label: 'To do', icon: 'edit' },
  done: { label: 'Done', icon: 'check' },
  disagree: { label: 'Disagree', icon: 'comment' },
};
const LETTER = 'response-to-reviewers.tex';
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const place = (l: PointLink) => `${l.file}${l.line ? `, line ${l.line}` : ''}`;

/** Answers that are typed stay on this device until the server has them. */
const drawerFor = (projectId: string, me: Me): Drawer => ({
  load: async () => (await textsOf(me)).answers(projectId),
  save: async (id, answer) => (await textsOf(me)).keepAnswer(projectId, id, answer),
});

/** Every point of a decision letter with its answer, and the response letter that comes out of them. */
export function Reply({ projectId, version, readOnly, me, onOpen }: Props) {
  const desk = useMemo(
    () => new ReplyDesk((method, path, body) => api(method, `/api/projects/${projectId}${path}`, body), drawerFor(projectId, me)),
    [projectId, me.id],
  );
  useSyncExternalStore(desk.watch, () => desk.version);
  useEffect(() => void desk.load(), [desk, version]);
  // Leaving the page must not lose the last words.
  useEffect(() => {
    const leave = () => document.visibilityState === 'hidden' && desk.sendAll();
    document.addEventListener('visibilitychange', leave);
    return () => {
      document.removeEventListener('visibilitychange', leave);
      desk.stop();
      desk.sendAll();
    };
  }, [desk]);
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [writing, setWriting] = useState(false);
  /** Points whose passages the paper no longer holds. */
  const [stale, setStale] = useState<string[]>([]);
  const points = desk.points;

  const goTo = (id: string) => {
    const card = document.getElementById(`point-${id}`);
    card?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    (card?.querySelector<HTMLElement>('textarea') ?? card)?.focus({ preventScroll: true });
  };

  const writeTex = async () => {
    setWriting(true);
    const write = (replace: boolean) =>
      post<{ path: string; open: number; stale: string[] }>(`/api/projects/${projectId}/reply/export`, { file: LETTER, replace });
    try {
      let made;
      try {
        made = await write(false);
      } catch (e) {
        if ((e as ApiError).status !== 409) throw e;
        const ok = await askFirst({
          title: `Write ${LETTER} again?`,
          body: 'It is made new from the points here. Edits you made in that file are replaced, and the version before is kept in History.',
          action: 'Write it again',
        });
        if (!ok) return;
        made = await write(true);
      }
      setStale(made.stale);
      const left = made.open ? ` ${count(made.open, 'point has', 'points have')} no answer yet.` : '';
      toast(`Saved ${made.path}.${left}`, 'success', 9000, { label: 'Open it', run: () => onOpen(made.path) });
    } catch (e) {
      toastError(e);
    } finally {
      setWriting(false);
    }
  };
  const save = async (kind: 'pdf' | 'md') => {
    setWriting(true);
    await saveFile(`/api/projects/${projectId}/reply/letter.${kind}`).then((name) => toast(`Saved ${name}`, 'success'), toastError);
    setWriting(false);
  };
  const clear = async () => {
    const ok = await askFirst({
      title: 'Delete all points?',
      body: 'All points and answers go, for everyone on this project.',
      action: 'Delete all points',
      danger: true,
    });
    if (ok)
      await removed(
        desk,
        points!.map((x) => x.id),
        desk.clear(),
        'All points deleted',
      );
  };

  const lost = <LostAnswers desk={desk} />;
  if (!points)
    return (
      <div className="submit-sheet">
        {desk.problem ? (
          <div className="empty" role="alert">
            <Icon name="alert" size={28} />
            <b>The points could not be read</b>
            <p>{desk.problem}</p>
            <button onClick={() => void desk.load()}>Try again</button>
          </div>
        ) : (
          <div className="empty" role="status">
            <Spinner size={22} />
            <b>Reading the points</b>
          </div>
        )}
      </div>
    );

  if (!points.length)
    return (
      <section className="submit-sheet" aria-label="Reply to reviewers">
        {lost}
        {readOnly ? (
          <div className="empty">
            <Icon name="chat" size={28} />
            <b>There are no points yet</b>
            <p>When someone who can edit this project pastes the decision letter, its points show up here.</p>
          </div>
        ) : (
          <div className="reply-start">
            <h1>Answer the reviewers</h1>
            <p className="muted">
              Paste the letter from the journal. Each comment in it becomes a point that you and your co-authors answer, and the answers become the letter you
              send back.
            </p>
            <PasteLetter onUse={(list) => desk.add(list)} />
          </div>
        )}
      </section>
    );

  const p = progress(points);
  const reviewers = reviewersOf(points);
  const shown = reviewers.map((r) => ({ ...r, points: open ? r.points.filter((x) => !isAnswered(x)) : r.points })).filter((r) => r.points.length);
  return (
    <div className="reply-view">
      <aside className="reply-list" aria-label="Points">
        <div className="reply-progress">
          <span role="status">{p.done === p.all ? `All ${p.all} points are settled` : `${p.done} of ${count(p.all, 'point')} settled`}</span>
          <div className="reply-bar" role="progressbar" aria-label="Points settled" aria-valuemin={0} aria-valuemax={p.all} aria-valuenow={p.done}>
            <i style={{ width: `${p.part * 100}%` }} />
          </div>
        </div>
        <nav className="reply-nav">
          {reviewers.map((r) => (
            <div key={r.name}>
              <h3>
                {r.name}
                <span className="n">
                  {progress(r.points).done} of {r.points.length}
                </span>
              </h3>
              {r.points.map((x) => (
                <button key={x.id} onClick={() => goTo(x.id)}>
                  <i className={`reply-dot ${x.state}`} aria-hidden />
                  <span className="visually-hidden">{STATE[x.state].label}: </span>
                  <b>{x.label}</b>
                  <span className="reply-first">{x.text.slice(0, 90)}</span>
                </button>
              ))}
            </div>
          ))}
        </nav>
      </aside>
      <section className="reply-main" aria-label="Answers">
        <h1 className="visually-hidden">Reply to the reviewers</h1>
        <div className="reply-tools">
          <div className="seg small" role="group" aria-label="Which points to show">
            <button className={open ? '' : 'active'} aria-pressed={!open} onClick={() => setOpen(false)}>
              All
            </button>
            <button className={open ? 'active' : ''} aria-pressed={open} onClick={() => setOpen(true)}>
              To do
            </button>
          </div>
          <span className="spacer" />
          {!readOnly && (
            <Menu
              align="right"
              trigger={(toggle, on) => (
                <button className="small ghost" onClick={toggle} aria-haspopup="menu" aria-expanded={on}>
                  Points <Icon name="chevronDown" size={12} />
                </button>
              )}
            >
              {(close) => (
                <>
                  <button onClick={() => (close(), setAdding(true))}>
                    <Icon name="plus" /> Add points
                  </button>
                  <button className="danger" onClick={() => (close(), void clear())}>
                    <Icon name="trash" /> Delete all points
                  </button>
                </>
              )}
            </Menu>
          )}
          <Menu
            align="right"
            trigger={(toggle, on) => (
              <button className="small primary" {...unlessBusy(writing, toggle)} aria-haspopup="menu" aria-expanded={on}>
                {writing && <Spinner size={12} />} Write the letter <Icon name="chevronDown" size={12} />
              </button>
            )}
          >
            {(close) => (
              <>
                {!readOnly && (
                  <button onClick={() => (close(), void writeTex())}>
                    <Icon name="file" /> Save as .tex in this project
                  </button>
                )}
                <button onClick={() => (close(), void save('pdf'))}>
                  <Icon name="pdf" /> Download as PDF
                </button>
                <button onClick={() => (close(), void save('md'))}>
                  <Icon name="download" /> Download as Markdown
                </button>
              </>
            )}
          </Menu>
        </div>
        {/* One place says how saving goes, so that thirty points don't all speak. */}
        <div className="visually-hidden" role="status">
          {desk.offline ? 'Your answers could not be saved. They are kept on this device and sent when the server is back.' : ''}
        </div>
        {lost}
        {stale.length > 0 && (
          <div className="banner warn reply-stale" role="status">
            <Icon name="alert" />
            <span>The paper has changed where these points link to it, and the letter quotes the old text: {stale.join('; ')}. Link the new text there.</span>
            <button className="icon-btn" onClick={() => setStale([])} aria-label="Dismiss" title="Dismiss">
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
        <div className="reply-scroll">
          {shown.length === 0 && (
            <div className="empty">
              <Icon name="check" size={28} />
              <b>Every point is settled</b>
              <p>Write the letter when you are ready.</p>
            </div>
          )}
          {shown.map((r) => (
            <section key={r.name} aria-label={r.name}>
              <h2 className="reply-who">{r.name}</h2>
              {r.points.map((x) => (
                <PointCard
                  key={x.id}
                  point={x}
                  first={r.points[0].id === x.id && reviewers.find((o) => o.name === r.name)!.points[0].id === x.id}
                  desk={desk}
                  readOnly={readOnly}
                  projectId={projectId}
                  onOpen={onOpen}
                />
              ))}
            </section>
          ))}
        </div>
      </section>
      {adding && (
        <Modal title="Add points" onClose={() => setAdding(false)} wide className="reply-add">
          <PasteLetter
            onUse={async (list) => {
              await desk.add(list);
              setAdding(false);
            }}
          />
        </Modal>
      )}
    </div>
  );
}

/** Takes the letter and shows the points in it before anything is kept. */
function PasteLetter({ onUse }: { onUse: (points: NewPoint[]) => Promise<unknown> }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState('');
  const { points, before, ratings } = useMemo(() => splitLetter(text), [text]);
  const reviewers = reviewersOf(points.map((p, i) => ({ ...p, id: String(i) }) as ReplyPoint));
  const use = async () => {
    setBusy(true);
    setRefused('');
    await onUse(points).catch((e: Error) => setRefused(e.message));
    setBusy(false);
  };
  const lines = before.split('\n').filter((l) => l.trim()).length;
  return (
    <div className="paste-letter">
      <label>
        Paste the decision letter, or the comments of one reviewer
        <textarea
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={'Reviewer #1:\n1. The introduction is too long.\n2. …'}
          spellCheck={false}
        />
      </label>
      <div className="paste-found">
        {points.length === 0 ? (
          <p className="muted">
            {text.trim()
              ? 'There are no points in this text.'
              : 'The points in the letter show up here before you use them. You can split and join them later.'}
          </p>
        ) : (
          <>
            <p role="status">
              <b>
                {count(reviewers.length, 'reviewer')}, {count(points.length, 'point')}
              </b>
              {lines > 0 && <span className="muted"> The start of the letter, {count(lines, 'line')}, is left out.</span>}
            </p>
            {ratings.length > 0 && (
              <p className="muted small">
                Ratings are left out:{' '}
                {[...new Set(ratings.map((r) => r.reviewer))]
                  .map(
                    (who) =>
                      `${who}, ${ratings
                        .filter((r) => r.reviewer === who)
                        .map((r) => r.text)
                        .join(', ')}`,
                  )
                  .join('; ')}
              </p>
            )}
            <div className="paste-list">
              {reviewers.map((r) => (
                <div key={r.name}>
                  <h3>{r.name}</h3>
                  <ol>
                    {r.points.map((p) => (
                      <li key={p.id}>
                        <b>{p.label || '·'}</b> {p.text.slice(0, 120)}
                        {p.text.length > 120 && '…'}
                      </li>
                    ))}
                  </ol>
                </div>
              ))}
            </div>
          </>
        )}
        {refused && (
          <p className="field-error" role="alert">
            {refused}
          </p>
        )}
        <button className="primary" disabled={!points.length} {...unlessBusy(busy, use)}>
          {busy && <Spinner size={13} />} {points.length ? `Use ${points.length === 1 ? 'this point' : `these ${points.length} points`}` : 'Use the points'}
        </button>
      </div>
    </div>
  );
}

/** Grows with what is in it, so that a long answer has no scroll bar of its own. */
function useHeight(value: string) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(76, el.scrollHeight + 2)}px`;
  }, [value]);
  return ref;
}

/** Something in a card went away, and the focus with it. The card itself takes it. */
const toCard = (id: string) => setTimeout(() => document.getElementById(`point-${id}`)?.focus({ preventScroll: true }), 0);

/** Runs a deletion and offers to take it back. */
async function removed(desk: ReplyDesk, ids: string[], deleting: Promise<unknown>, says: string) {
  try {
    await deleting;
    toast(says, 'info', 12_000, { label: 'Undo', run: () => void desk.restore(ids).catch(toastError) });
  } catch (e) {
    toastError(e);
  }
}

/** Answers whose point is gone, until someone decides what becomes of them. */
function LostAnswers({ desk }: { desk: ReplyDesk }) {
  return [...desk.lost].map(([id, answer]) => (
    <div key={id} className="point-clash" role="alert">
      <b>Your answer could not be saved, because its point was deleted or joined to another one</b>
      <div>
        <span>Your answer</span>
        <p>{answer}</p>
      </div>
      <button className="small primary" onClick={() => void desk.bringBack(id).catch(toastError)}>
        Bring the point back
      </button>
      <button className="small" onClick={() => copyText(answer)}>
        Copy the answer
      </button>
      <button className="small" onClick={() => desk.letGo(id)}>
        Delete the answer
      </button>
    </div>
  ));
}

interface CardProps {
  point: ReplyPoint;
  first: boolean;
  desk: ReplyDesk;
  readOnly: boolean;
  projectId: string;
  onOpen: Props['onOpen'];
}

function PointCard({ point, first, desk, readOnly, projectId, onOpen }: CardProps) {
  const [editing, setEditing] = useState(false);
  const [linking, setLinking] = useState(false);
  const answer = desk.answerOf(point.id);
  const box = useHeight(answer);
  const name = pointName(point);
  const flush = () => void desk.send(point.id);

  const mine = desk.clashes.get(point.id);
  const act = (p: Promise<unknown>) => void p.catch(toastError);
  const remove = async () => {
    await desk.send(point.id);
    // The focus goes on to the next point, or to the one before the last.
    const cards = [...document.querySelectorAll<HTMLElement>('.point')];
    const at = cards.findIndex((c) => c.id === `point-${point.id}`);
    (cards[at + 1] ?? cards[at - 1])?.focus();
    await removed(desk, [point.id], desk.remove(point.id), `${name} deleted`);
  };
  const joinUp = async () => {
    const above = document.getElementById(`point-${point.id}`)?.previousElementSibling?.id.replace(/^point-/, '');
    await desk.send(point.id);
    try {
      await desk.merge(point.id);
      if (above) toCard(above);
    } catch (e) {
      toastError(e);
    }
  };
  const rename = async () => {
    const label = await askText({
      title: 'Number of this point',
      body: 'As the reviewer counts, so that they find it again.',
      label: 'Number',
      value: point.label,
      action: 'Save',
    });
    if (label !== null) act(desk.change(point.id, { label }));
  };
  const setLinks = (links: PointLink[]) => act(desk.change(point.id, { links }));

  return (
    <article className={`point ${point.state}`} id={`point-${point.id}`} tabIndex={-1} aria-label={`${point.reviewer}, ${name}`}>
      <header>
        <h3>{name}</h3>
        <span className="muted small point-saved">
          {desk.isTyped(point.id) && desk.offline
            ? 'Kept on this device'
            : desk.isTyped(point.id) || desk.saving.has(point.id)
              ? 'Saving'
              : point.by
                ? `Saved, last by ${point.by}`
                : ''}
        </span>
        <div className="seg small" role="group" aria-label={`State of ${name.toLowerCase()}`}>
          {(Object.keys(STATE) as PointState[]).map((s) => (
            <button
              key={s}
              className={point.state === s ? 'active' : ''}
              aria-pressed={point.state === s}
              disabled={readOnly}
              onClick={() => (flush(), act(desk.change(point.id, { state: s })))}
            >
              {STATE[s].label}
            </button>
          ))}
        </div>
        {!readOnly && (
          <Menu
            align="right"
            trigger={(toggle, on) => (
              <button className="icon-btn" onClick={toggle} aria-label={`Actions for ${name.toLowerCase()}`} aria-haspopup="menu" aria-expanded={on}>
                <Icon name="more" size={15} />
              </button>
            )}
          >
            {(close) => (
              <>
                <button onClick={() => (close(), setEditing(true))}>
                  <Icon name="edit" /> Edit or split the text
                </button>
                {!first && (
                  <button onClick={() => (close(), void joinUp())}>
                    <Icon name="arrowUp" /> Join to the point above
                  </button>
                )}
                <button onClick={() => (close(), void rename())}>
                  <Icon name="tag" /> Change the number
                </button>
                <button className="danger" onClick={() => (close(), void remove())}>
                  <Icon name="trash" /> Delete
                </button>
              </>
            )}
          </Menu>
        )}
      </header>
      {editing ? <EditText point={point} desk={desk} onClose={() => (setEditing(false), toCard(point.id))} /> : <blockquote>{point.text}</blockquote>}

      {mine !== undefined ? (
        <div className="point-clash" role="alert">
          <b>{point.by ?? 'Someone'} changed this answer while you were writing</b>
          <div>
            <span>Yours</span>
            <p>{mine || 'Empty'}</p>
            <span>Theirs</span>
            <p>{point.answer || 'Empty'}</p>
          </div>
          <button className="small primary" onClick={() => act(desk.settle(point.id, [point.answer, mine].filter(Boolean).join('\n\n')))}>
            Keep both
          </button>
          <button className="small" onClick={() => act(desk.settle(point.id, mine))}>
            Keep yours
          </button>
          <button className="small" onClick={() => act(desk.settle(point.id, null))}>
            Keep theirs
          </button>
        </div>
      ) : (
        <textarea
          ref={box}
          value={answer}
          readOnly={readOnly}
          aria-label={`Answer to ${name.toLowerCase()}`}
          placeholder={readOnly ? 'There is no answer yet' : 'Your answer. LaTeX such as $x^2$ works.'}
          onChange={(e) => desk.write(point.id, e.target.value)}
          onBlur={flush}
        />
      )}

      {point.links.length > 0 && (
        <ul className="point-links" aria-label="Linked passages">
          {point.links.map((l, i) => (
            <li key={i}>
              <button className="link small" onClick={() => onOpen(l.file, l.line ?? undefined)}>
                <Icon name={l.kind === 'place' ? 'pin' : 'diff'} size={13} /> {place(l)}
                {l.since && `, since ${l.since}`}
              </button>
              {!readOnly && (
                <button
                  className="icon-btn tiny"
                  aria-label={`Remove the link to ${place(l)}`}
                  title="Remove"
                  onClick={() => (setLinks(point.links.filter((x) => x !== l)), toCard(point.id))}
                >
                  <Icon name="close" size={12} />
                </button>
              )}
              {l.was && <p className="was">{l.was}</p>}
              {l.quote && <p className={l.kind === 'place' ? '' : 'now'}>{l.quote}</p>}
            </li>
          ))}
        </ul>
      )}
      {!readOnly && (
        <button className="small ghost point-link" onClick={() => setLinking(true)}>
          <Icon name="link" size={13} /> Link to the paper
        </button>
      )}
      {linking && (
        <LinkPicker
          projectId={projectId}
          title={`${point.reviewer}, ${name.toLowerCase()}`}
          onClose={() => setLinking(false)}
          onPick={(links) => {
            setLinking(false);
            setLinks([...point.links, ...links.filter((l) => !point.links.some((x) => sameLink(x, l)))]);
          }}
        />
      )}
    </article>
  );
}

/** The reviewer's own words, to correct them or to cut a point in two. */
function EditText({ point, desk, onClose }: { point: ReplyPoint; desk: ReplyDesk; onClose: () => void }) {
  const [text, setText] = useState(point.text);
  const [refused, setRefused] = useState('');
  const box = useHeight(text);
  const run = async (split: boolean) => {
    // The server cuts spaces off the front, which moves everything behind them.
    const at = (box.current?.selectionStart ?? 0) - (text.length - text.trimStart().length);
    try {
      if (text.trim() !== point.text) await desk.change(point.id, { text });
      if (split) await desk.split(point.id, at);
      onClose();
    } catch (e) {
      setRefused((e as Error).message);
    }
  };
  return (
    <div className="point-edit">
      <textarea autoFocus ref={box} value={text} onChange={(e) => setText(e.target.value)} aria-label="Text of the reviewer" />
      {refused && (
        <p className="field-error" role="alert">
          {refused}
        </p>
      )}
      <div className="row">
        <button className="small primary" disabled={!text.trim()} onClick={() => void run(false)}>
          Save the text
        </button>
        <button className="small" title="Put the cursor where the second point starts" onClick={() => void run(true)}>
          Split at the cursor
        </button>
        <button className="small ghost" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}
