import * as Y from 'yjs';
import { pinner, type Change } from './tracking.js';

/** What became of the comments and suggestions that one person left. */
export interface Decided {
  id: string;
  file: string;
  inserted: string;
  deleted: string;
  accepted: boolean;
  /** The name of whoever decided. */
  by: string;
  at: number;
}
/** A comment that somebody else deleted. */
export interface DeletedComment {
  id: string;
  body: string;
  quote: string;
  /** The name of whoever deleted it. */
  by: string;
  at: number;
}
export interface Outcome {
  /** When this person last said they had read the paper. */
  since: number | null;
  /** Their comments that were open then. `answered` ones are still open. */
  comments: { total: number; resolved: number; answered: number };
  suggestions: { accepted: number; rejected: number };
  /** The suggestions that were decided since, newest first. */
  decided: Decided[];
  /** Their comments that others deleted since, newest first. */
  deleted?: DeletedComment[];
}
export const NO_OUTCOME: Outcome = { since: null, comments: { total: 0, resolved: 0, answered: 0 }, suggestions: { accepted: 0, rejected: 0 }, decided: [] };

/** "23 December", with the year when it is another one. */
export function dayOf(at: number, now = Date.now()): string {
  const [d, today] = [new Date(at), new Date(now)];
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(d.getFullYear() !== today.getFullYear() && { year: 'numeric' }) });
}

/** One sentence for the person who left the notes. Null when nothing happened to them. */
export function sayOutcome({ since, comments: c, suggestions: s, deleted = [] }: Outcome, now = Date.now()): string | null {
  const parts: string[] = [];
  const mine = c.total === 1 ? 'your comment' : '';
  if (c.resolved)
    parts.push(
      mine
        ? `${mine} is dealt with`
        : c.resolved === c.total
          ? `all ${c.total} of your comments are dealt with`
          : `${c.resolved} of your ${c.total} comments ${c.resolved === 1 ? 'is' : 'are'} dealt with`,
    );
  if (c.answered) {
    const has = c.answered === 1 ? 'has' : 'have';
    parts.push(mine ? `${mine} has an answer` : `${c.answered}${c.resolved ? '' : ` of your ${c.total} comments`} ${has} an answer`);
  }
  if (deleted.length) {
    const [n, by] = [deleted.length, [...new Set(deleted.map((d) => d.by))]];
    const which = !parts.length ? ' of your comments' : mine ? ' more' : '';
    parts.push(`${n}${which} ${n === 1 ? 'was' : 'were'} deleted by ${by.length > 1 ? `${by.slice(0, -1).join(', ')} and ${by.at(-1)}` : by[0]}`);
  }
  let named = false;
  for (const [n, what] of [
    [s.accepted, 'accepted'],
    [s.rejected, 'rejected'],
  ] as const) {
    if (!n) continue;
    parts.push(`${n}${named ? '' : parts.length ? (n === 1 ? ' suggestion' : ' suggestions') : ' of your suggestions'} ${n === 1 ? 'was' : 'were'} ${what}`);
    named = true;
  }
  if (!parts.length) return null;
  const all = `${parts.join(', ')}.`;
  return since ? `Since you read it on ${dayOf(since, now)}: ${all}` : all[0].toUpperCase() + all.slice(1);
}

/** A suggestion with what it takes to tell later how it ended. */
export interface Kept {
  change: Change;
  from: Y.RelativePosition;
  to: Y.RelativePosition;
  /** What stood behind a deletion. */
  after: string;
}

export function keep(doc: Y.Doc, changes: Change[]): Kept[] {
  const text = doc.getText('content');
  const now = changes.length ? text.toString() : '';
  const pin = pinner(doc);
  return changes.map((change) => ({
    change,
    // A place holds on to a letter: for a deletion the one before it, or at the very start the one behind.
    from: pin(change.from, change.inserted || !change.from ? 0 : -1),
    to: pin(change.to, -1),
    after: change.inserted ? '' : now.slice(change.from, change.from + change.deleted.length),
  }));
}

/** Whether a suggestion that is gone was accepted. New words are still there then, and struck words didn't come back. */
export function verdict(doc: Y.Doc, { change, from, to, after }: Kept): boolean {
  const place = (p: Y.RelativePosition) => Y.createAbsolutePositionFromRelativePosition(p, doc)?.index ?? 0;
  if (change.inserted) return place(to) > place(from);
  const now = doc.getText('content').toString();
  const at = place(from);
  // Words struck at the very start come back there, even when something was typed before them.
  if (from.assoc >= 0) return !now.slice(0, at).startsWith(change.deleted) && !now.slice(0, at).endsWith(change.deleted);
  const back = change.deleted + after;
  return now.slice(at, at + back.length) !== back;
}
