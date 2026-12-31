import type { Comment, Member } from '../../api';
import type { Change } from '../../../../shared/tracking';

export interface NoteUser {
  id: string;
  name: string;
  color: string;
}

export interface NoteReply {
  id: string;
  user: NoteUser;
  at: number;
  body: string;
  names?: Record<string, string>;
  /** Its author changed it later. */
  edited?: boolean;
}

export interface NoteBox {
  page: number;
  h: number;
  v: number;
  width: number;
  height: number;
}

/** A comment or a suggestion, the same wherever it shows: beside the source, beside the page and in the list. */
export interface Note {
  id: string;
  kind: 'comment' | 'suggestion';
  /** Null for a comment on the whole paper. */
  file: string | null;
  line?: number | null;
  user: NoteUser;
  at: number;
  quote?: string;
  body?: string;
  names?: Record<string, string>;
  edited?: boolean;
  replies?: NoteReply[];
  resolved?: boolean | number;
  inserted?: string;
  deleted?: string;
  /** The ids of the tracked changes that a suggestion is made of. */
  ids?: string[];
  /** Where it stands in the PDF, and the words to look for there. */
  boxes?: NoteBox[];
  words?: string;
  /** A point in the PDF that was chosen where there are no words, such as one in a figure. */
  spot?: { page: number; x: number; y: number };
  /** Came after this person last said they had read the paper. */
  since?: boolean;
  /** The words that stand there now are not the ones it was written about. */
  moved?: boolean;
  near?: boolean;
}

const GRAY = '#64748b';
const userOf = (id: string, name: string, members: Member[]): NoteUser => {
  const m = members.find((x) => x.id === id);
  return { id, name: m?.name ?? name, color: m?.color ?? GRAY };
};

/** Comment threads as notes, in the order they were started. */
export function fromThreads(comments: Comment[], members: Member[]): Note[] {
  const threads = new Map<string, Comment[]>();
  for (const c of comments) threads.set(c.threadId, [...(threads.get(c.threadId) ?? []), c]);
  return [...threads.values()].map(([root, ...rest]) => ({
    id: root.threadId,
    kind: 'comment',
    file: root.file || null,
    user: userOf(root.userId, root.userName, members),
    at: root.createdAt,
    quote: root.quote,
    body: root.body,
    names: root.names,
    edited: !!root.editedAt,
    resolved: !!root.resolved,
    replies: rest.map((c) => ({ id: c.id, user: userOf(c.userId, c.userName, members), at: c.createdAt, body: c.body, names: c.names, edited: !!c.editedAt })),
  }));
}

/** The pending suggestions of one file as notes. */
export const fromChanges = (changes: Change[], file: string, members: Member[]): Note[] =>
  changes.map((c) => ({
    id: c.ids.join(),
    kind: 'suggestion',
    file,
    user: userOf(c.user, c.name, members),
    at: c.time,
    inserted: c.inserted,
    deleted: c.deleted,
    ids: c.ids,
  }));

const first = (name: string) => name.trim().split(/\s+/)[0] || 'someone';

/** "Suggestion by Emmy": what a screen reader says for the whole note. */
/** What to say about a comment that doesn't stand at the very words that were chosen. */
export const whereItStands = ({ note, part }: { note?: Note; part?: boolean }) =>
  part
    ? 'The comment stands at the first of the two passages.'
    : note?.file === null
      ? "The app couldn't find these words in the source, so the comment is with those on the whole paper."
      : note?.moved
        ? 'Someone changed these words since the pages were made. The comment says which words you meant.'
        : 'The comment stands at the paragraph, not at the exact words.';

export const noteLabel = (n: Note) => `${n.kind === 'suggestion' ? 'Suggestion' : 'Comment'} by ${n.user.name}`;

/** What a comment is about, for those who don't see where it stands. */
export const noteAbout = (n: Note) => (n.kind === 'suggestion' ? '' : n.file === null ? 'on the whole paper' : n.quote ? `on "${clip(n.quote, 80)}"` : '');

/** The whole note in one sentence, for a mark without words and for a cursor that comes into it. */
export function noteSays(n: Note): string {
  const parts =
    n.kind === 'suggestion' ? [n.deleted && `take out "${clip(n.deleted, 80)}"`, n.inserted && `put in "${clip(n.inserted, 80)}"`] : [clip(n.body ?? '')];
  return [`${noteLabel(n)}: ${parts.filter(Boolean).join(', ')}`, noteAbout(n)].filter(Boolean).join(', ');
}

/** "Emmy's deletion": what a button acts on. */
export function changeName(n: Note): string {
  const what = n.inserted && n.deleted ? 'replacement' : n.deleted ? 'deletion' : 'insertion';
  return `${first(n.user.name)}'s ${what}`;
}

/** Line ends as a sign, and the middle of a long passage left out. */
export function clip(s: string, max = 180): string {
  const one = s.replace(/\s*\n\s*/g, ' ↵ ');
  return one.length > max ? `${one.slice(0, Math.ceil(max * 0.66))} … ${one.slice(-Math.floor(max * 0.22))}` : one;
}

/** The first words of a passage. */
export const start = (s: string, max: number) => (s.length > max ? `${s.slice(0, max).replace(/\s+\S*$/, '')}…` : s);

export interface NoteFilter {
  kind: 'all' | 'comment' | 'suggestion';
  /** A person's id, or an empty string for everyone. */
  user: string;
  /** Only this file. Null for the whole project. */
  file: string | null;
  resolved: boolean;
}
export const filterNotes = (notes: Note[], f: NoteFilter) =>
  notes.filter(
    (n) =>
      (f.kind === 'all' || n.kind === f.kind) &&
      (!f.user || n.user.id === f.user || !!n.replies?.some((r) => r.user.id === f.user)) &&
      (f.file === null || n.file === f.file) &&
      (f.resolved || !n.resolved),
  );

/** The one after or before `at`, round the end. */
export function step(ids: string[], at: string | null, by: 1 | -1): string | null {
  if (!ids.length) return null;
  const i = at === null ? -1 : ids.indexOf(at);
  if (i < 0) return by > 0 ? ids[0] : ids[ids.length - 1];
  return ids[(i + by + ids.length) % ids.length];
}
