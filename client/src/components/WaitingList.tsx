import { useCallback, useEffect, useRef, useState } from 'react';
import { CAN, placeOf, sayWaiting, type WaitingItem } from '../../../shared/waiting';
import { del, get, post, timeAgo } from '../api';
import { navigate } from '../router';
import { Avatar, Icon, Spinner, toast, toastError } from './ui';

const POLL = 60_000;
const CHANGED = 'ool:waiting';

/** Goes to where something waits. News is off the list then, and work is marked as seen. */
export function openWaiting(item: WaitingItem) {
  void post(`/api/waiting/${item.id}/open`)
    .then(() => window.dispatchEvent(new Event(CHANGED)))
    .catch(() => {});
  navigate(placeOf(item));
}

/** The editor passes on what the server says about this person's list. */
export function heardWaiting(item?: WaitingItem) {
  window.dispatchEvent(new Event(CHANGED));
  if (item && (item.kind === 'mention' || item.kind === 'access' || item.kind === 'answer'))
    toast(`${item.who.name} ${sayWaiting(item)}`, 'info', 9000, { label: 'Show', run: () => openWaiting(item) });
}

/** What waits for the signed-in person. It asks again every minute, when the page comes back into view, and when there is news. */
export function useWaiting() {
  const [data, setData] = useState<{ items: WaitingItem[]; unseen: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      get<{ items: WaitingItem[]; unseen: number }>('/api/waiting').then(
        (d) => (setData(d), setError(null)),
        (e: Error) => setError(e.message),
      ),
    [],
  );
  useEffect(() => {
    const look = () => document.visibilityState === 'visible' && void load();
    void load();
    const timer = setInterval(look, POLL);
    document.addEventListener('visibilitychange', look);
    window.addEventListener(CHANGED, load);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
      window.removeEventListener(CHANGED, load);
    };
  }, [load]);
  return { items: data?.items ?? null, unseen: data?.unseen ?? 0, error, reload: load };
}

/** Mentions, replies, suggestions and requests, newest first. With `quiet` it takes no room while there is nothing to show. */
export function WaitingList({ quiet, onAnswered }: { quiet?: boolean; onAnswered?: () => void }) {
  const { items, unseen, error, reload } = useWaiting();
  const [all, setAll] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  if (quiet && !error && !items?.length) return null;

  // The button that was pressed goes with its line, so the focus moves to the heading.
  const settle = async (act: Promise<unknown>) => {
    try {
      await act;
      heading.current?.focus();
    } catch (e) {
      toastError(e);
    }
    await reload();
  };
  const answer = (i: WaitingItem, accept: boolean) =>
    settle(
      post(`/api/projects/${i.project.id}/access-requests/${i.who.id}`, { accept }).then(() => {
        toast(accept ? `${i.who.name} can ${CAN[i.role ?? 'viewer']} ${i.project.name} now` : `You said no to ${i.who.name}`, 'success');
        onAnswered?.();
      }),
    );

  return (
    <section className="waiting" aria-labelledby="waiting-title">
      <header>
        <h2 id="waiting-title" ref={heading} tabIndex={-1}>
          Waiting for you
        </h2>
        {unseen > 0 && (
          <>
            <span className="count" aria-label={`${unseen} new`}>
              {unseen}
            </span>
            <button className="ghost small" onClick={() => settle(post('/api/waiting/seen'))}>
              Mark all as seen
            </button>
          </>
        )}
      </header>
      {error && (
        <p className="waiting-note" role="alert">
          <Icon name="alert" /> Could not load this list. {error}
          <button className="small" onClick={() => void reload()}>
            Try again
          </button>
        </p>
      )}
      {!items && !error && (
        <p className="waiting-note">
          <Spinner /> Loading
        </p>
      )}
      {items?.length === 0 && <p className="waiting-note">Nothing waits for you. Mentions, replies, suggestions and requests show up here.</p>}
      {!!items?.length && (
        <ul>
          {(all ? items : items.slice(0, 5)).map((i) => (
            <li key={i.id} className={i.seen ? 'seen' : ''}>
              <button className="waiting-open" onClick={() => openWaiting(i)}>
                <Avatar name={i.who.name} color={i.who.color} size={26} />
                <span className="waiting-what">
                  <span>
                    {!i.seen && <span className="visually-hidden">New: </span>}
                    <b>{i.who.name}</b> {sayWaiting(i)}
                  </span>
                  {i.text && <span className="waiting-text">{i.text}</span>}
                  <span className="muted small">
                    {i.project.name}, {timeAgo(i.at)}
                  </span>
                </span>
              </button>
              {i.kind === 'access' && (
                <span className="waiting-answer">
                  <button className="primary small" onClick={() => answer(i, true)} aria-label={`Accept the request of ${i.who.name}`}>
                    Accept
                  </button>
                  <button className="small" onClick={() => answer(i, false)} aria-label={`Decline the request of ${i.who.name}`}>
                    Decline
                  </button>
                </span>
              )}
              <button
                className="icon-btn"
                title="Take off this list"
                aria-label={`Take off this list: ${i.who.name} ${sayWaiting(i)}`}
                onClick={() => settle(del(`/api/waiting/${i.id}`))}
              >
                <Icon name="close" size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {!all && (items?.length ?? 0) > 5 && (
        <button className="ghost small waiting-more" onClick={() => setAll(true)}>
          Show all {items!.length}
        </button>
      )}
    </section>
  );
}
