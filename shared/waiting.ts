/** What waits for someone, and what to say about it. */
export type WaitingKind = 'mention' | 'reply' | 'suggestion' | 'access' | 'answer' | 'added' | 'owner' | 'finished';

export interface WaitingItem {
  id: string;
  kind: WaitingKind;
  project: { id: string; name: string };
  who: { id: string; name: string; color: string };
  file: string | null;
  threadId: string | null;
  /** The start of the message, for mentions, replies and someone who has read the paper. */
  text: string;
  /** The role asked for or given. An answer without one is a no. */
  role: 'owner' | 'editor' | 'reviewer' | 'viewer' | null;
  /** How many suggestions wait, or how many remarks somebody left. */
  count: number;
  at: number;
  seen: boolean;
}

export const CAN = { owner: 'own', editor: 'edit', reviewer: 'suggest changes in', viewer: 'view' } as const;

/** What happened, after the name of who did it. */
export function sayWaiting(i: WaitingItem): string {
  const can = CAN[i.role ?? 'viewer'];
  switch (i.kind) {
    case 'mention':
      return i.threadId ? `mentioned you in a comment on ${i.file ?? 'the paper'}` : 'mentioned you in the chat';
    case 'reply':
      return `replied to a comment on ${i.file ?? 'the paper'}`;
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
      return i.count ? `has read the paper and left ${i.count === 1 ? 'one remark' : `${i.count} remarks`}` : 'has read the paper and left no new remarks';
  }
}

/** Where pressing it leads. The editor reads the part after the question mark. */
export function placeOf(i: WaitingItem): string {
  const q = new URLSearchParams();
  if (i.file) q.set('file', i.file);
  if (i.threadId) q.set('thread', i.threadId);
  if (i.kind === 'mention' && !i.threadId) q.set('open', 'chat');
  if (i.kind === 'suggestion') q.set('open', 'suggestions');
  if (i.kind === 'access') q.set('open', 'share');
  if (i.kind === 'finished') q.set('mode', 'read');
  const rest = q.toString();
  return `/project/${i.project.id}${rest ? `?${rest}` : ''}`;
}
