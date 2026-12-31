/** What waits for someone, and what to say about it. */
export type WaitingKind =
  'mention' | 'reply' | 'reopened' | 'suggestion' | 'access' | 'answer' | 'added' | 'owner' | 'finished' | 'commented' | 'resolved' | 'accepted' | 'rejected';

export interface WaitingItem {
  id: string;
  kind: WaitingKind;
  project: { id: string; name: string };
  who: { id: string; name: string; color: string };
  file: string | null;
  threadId: string | null;
  /** The start of the message, for mentions, replies and someone who has read the paper. */
  text: string;
  /** The words that the thread is about. */
  quote?: string;
  /** The thread is one that this person started. */
  mine?: boolean;
  /** The role asked for or given. An answer without one is a no. */
  role: 'owner' | 'editor' | 'reviewer' | 'viewer' | null;
  /** How many suggestions wait, how many notes or comments somebody left, or how many of this person's own were dealt with. */
  count: number;
  at: number;
  seen: boolean;
}

export const CAN = { owner: 'own', editor: 'edit', reviewer: 'suggest changes in', viewer: 'view' } as const;

/** Names a comment by the words it is about, since a reader doesn't know the files. */
function theComment(i: WaitingItem): string {
  const words = i.quote?.replace(/\s+/g, ' ').trim() ?? '';
  const on = words ? ` on “${words.length > 40 ? `${words.slice(0, 39).trimEnd()}…` : words}”` : '';
  return `${i.mine ? 'your comment' : 'a comment'}${on}`;
}

/** What happened, after the name of who did it. */
export function sayWaiting(i: WaitingItem): string {
  const can = CAN[i.role ?? 'viewer'];
  switch (i.kind) {
    case 'mention':
      return i.threadId ? `mentioned you in ${theComment(i)}` : 'mentioned you in the chat';
    case 'reply':
      return `replied to ${theComment(i)}`;
    case 'reopened':
      return `opened ${theComment(i)} again`;
    case 'suggestion':
      return `suggested ${i.count === 1 ? 'a change' : `${i.count} changes`} in ${i.file}`;
    case 'access':
      return `asks to ${can} this project`;
    case 'answer':
      return i.role ? `said yes: you can ${can} this project now` : 'said no to more access';
    case 'added':
      return `added you. You can ${can} this project`;
    case 'owner':
      return 'made you the owner of this project';
    case 'finished':
      return i.count ? `has read the paper and left ${i.count === 1 ? 'one note' : `${i.count} notes`}` : 'has read the paper and left no new notes';
    case 'commented':
      return i.count === 1 ? `left ${theComment(i)}` : `left ${i.count} comments`;
    case 'resolved':
      return i.count === 1 ? `resolved ${theComment({ ...i, mine: true })}` : `resolved ${i.count} of your comments`;
    case 'accepted':
    case 'rejected':
      return `${i.kind} ${i.count === 1 ? 'your suggestion' : `${i.count} of your suggestions`}`;
  }
}

/** What is new in one project for someone who left notes there: "2 answers for you, 1 of your notes was decided on". Empty when nothing is. */
export function sayNews(items: WaitingItem[]): string {
  const fresh = items.filter((i) => !i.seen);
  const answers = fresh.filter((i) => i.kind === 'reply' || i.kind === 'mention').length;
  const decided = fresh.filter((i) => ['resolved', 'accepted', 'rejected'].includes(i.kind)).reduce((n, i) => n + i.count, 0);
  return [
    answers && `${answers === 1 ? '1 answer' : `${answers} answers`} for you`,
    decided && `${decided} of your notes ${decided === 1 ? 'was' : 'were'} decided on`,
  ]
    .filter(Boolean)
    .join(', ');
}

/** Where pressing it leads. The editor reads the part after the question mark. */
export function placeOf(i: WaitingItem): string {
  const q = new URLSearchParams();
  const settled = i.kind === 'resolved' || i.kind === 'accepted' || i.kind === 'rejected';
  if (i.file) q.set('file', i.file);
  if (i.threadId) q.set('thread', i.threadId);
  if (i.kind === 'mention' && !i.threadId) q.set('open', 'chat');
  if (i.kind === 'suggestion') q.set('open', 'suggestions');
  if (i.kind === 'access') q.set('open', 'share');
  if (settled && !i.threadId) q.set('open', 'outcome');
  if (settled || i.kind === 'finished' || i.kind === 'commented') q.set('mode', 'read');
  const rest = q.toString();
  return `/project/${i.project.id}${rest ? `?${rest}` : ''}`;
}
