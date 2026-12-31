import type { Role } from '../api';

/** The four stages of a paper, which are the four screens of a project. */
export type Mode = 'write' | 'read' | 'history' | 'submit';
export const MODES: [Mode, string][] = [
  ['write', 'Write'],
  ['read', 'Read'],
  ['history', 'History'],
  ['submit', 'Submit'],
];

interface Who {
  role: Role;
  guest: boolean;
}

/** What stands in the header, and what only the project menu offers. Someone who came to read should see one thing to do. */
export function modesFor({ role, guest }: Who): { header: Mode[]; menu: Mode[] } {
  // Submitting is the authors' business. A guest who may suggest can do that in the source too.
  if (guest && role === 'editor') return { header: ['write', 'read'], menu: ['history'] };
  if (guest) return { header: ['read'], menu: role === 'viewer' ? ['history'] : ['write', 'history'] };
  if (role === 'viewer') return { header: ['read', 'history'], menu: ['write', 'submit'] };
  return { header: ['write', 'read', 'history', 'submit'], menu: [] };
}

const isMode = (x: unknown): x is Mode => MODES.some(([m]) => m === x);

/** The mode in the address, as in /project/x?mode=read. */
export function modeOf(loc: string): Mode | null {
  const m = new URLSearchParams(loc.split('?')[1] ?? '').get('mode');
  return isMode(m) ? m : null;
}

/** The same address in another mode. What else it holds stays. */
export function withMode(loc: string, m: Mode): string {
  const [path, query] = loc.split('?');
  const q = new URLSearchParams(query);
  q.set('mode', m);
  return `${path}?${q}`;
}

/** Where a project opens: what the address says, then where this person was last, then what they are here for. */
export function startMode(asked: Mode | null, last: unknown, who: Who, phone: boolean): Mode {
  // A guest has no Submit, not from an address either.
  if (asked && !(asked === 'submit' && who.guest)) return asked;
  // Whoever came to read starts with the pages, also after a look at the source.
  if ((who.guest && who.role !== 'editor') || who.role === 'viewer') return 'read';
  if (last === 'write' || last === 'read') return last;
  return phone || who.role === 'reviewer' ? 'read' : 'write';
}

type Key = Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'code'>;

/**
 * Alt+1 to Alt+4. On a Mac, Option and a number types a character (Option+3 is a hash sign on British keyboards),
 * so there it is Control. AltGr arrives as Ctrl and Alt together and is left alone for the same reason.
 */
export function modeKey(e: Key, mac: boolean): Mode | null {
  if (e.metaKey || e.shiftKey || (mac ? !e.ctrlKey || e.altKey : !e.altKey || e.ctrlKey)) return null;
  const n = /^Digit([1-4])$/.exec(e.code)?.[1];
  return n ? MODES[Number(n) - 1][0] : null;
}
export const modeShortcut = (m: Mode, mac: boolean) => `${mac ? 'Ctrl' : 'Alt'}+${MODES.findIndex(([x]) => x === m) + 1}`;
