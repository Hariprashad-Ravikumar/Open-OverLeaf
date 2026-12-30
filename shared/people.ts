/** Names of guests, and people named inside a message. Used by the server and the page. */

const GUEST = ' (guest)';
/** Letters that show as nothing. With them a name could push its mark out of sight, or turn it around. */
const INVISIBLE = /[\p{C}\u115f\u1160\u2800\u3164\uffa0]/gu;

/** What a guest typed as their name, on one line and without anything that hides. Empty when there is no name in it. */
export function bareName(typed: unknown): string {
  const name = String(typed ?? '')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .replace(INVISIBLE, '')
    .replace(/(\s*\(guest\))+\s*$/i, '')
    .trim();
  return /[\p{L}\p{N}]/u.test(name) ? [...name].slice(0, 40).join('').trim() : '';
}

/** The name as everyone sees it: nobody can check who a guest is, so the name always says so. */
export const guestName = (typed: unknown) => bareName(typed) + GUEST;
export const isGuestName = (name: string) => name.endsWith(GUEST);

// ---------------------------------------------------------------- mentions
// A mention is kept as @[person's id], so it still points at the right person after they change their name.
const MENTION = /@\[([\w-]{1,40})\]/g;

export interface Named {
  id: string;
  name: string;
  username?: string;
}

/** The ids of the people a message names. */
export const mentionedIn = (body: string): string[] => [...new Set([...body.matchAll(MENTION)].map((m) => m[1]))];

/** Leaves mentions of people in the project, and takes the brackets off anything else that looks like one. */
export const keepMentions = (body: string, known: (id: string) => boolean) => body.replace(MENTION, (all, id: string) => (known(id) ? all : `@${id}`));

/** The message in pieces: text, and the ids of the people named between. */
export function splitMentions(body: string): (string | { id: string })[] {
  const out: (string | { id: string })[] = [];
  let at = 0;
  for (const m of body.matchAll(MENTION)) {
    if (m.index > at) out.push(body.slice(at, m.index));
    out.push({ id: m[1] });
    at = m.index + m[0].length;
  }
  if (at < body.length) out.push(body.slice(at));
  return out;
}

/** The message as plain text, with names. */
export const readable = (body: string, nameOf: (id: string) => string | undefined) =>
  splitMentions(body)
    .map((p) => (typeof p === 'string' ? p : `@${nameOf(p.id) ?? 'someone'}`))
    .join('');

const wordy = /[\p{L}\p{N}_]/u;

/**
 * Turns every "@Ada Lovelace" in a typed message into a mention. `picked` holds the ids chosen
 * from the list in order, which settles it when two people have the same name.
 */
export function writeMentions(text: string, people: Named[], picked: string[] = []): string {
  const names = people
    .flatMap((p) => [
      { id: p.id, name: p.name },
      { id: p.id, name: p.username ?? '' },
    ])
    .filter((n) => n.name)
    .sort((a, b) => b.name.length - a.name.length);
  const waiting = [...picked];
  let out = '';
  for (let i = 0; i < text.length;) {
    if (text[i] === '@' && !(i && wordy.test(text[i - 1]))) {
      const rest = text.slice(i + 1);
      const fits = names.filter(
        (n) => rest.slice(0, n.name.length).toLowerCase() === n.name.toLowerCase() && !(rest[n.name.length] && wordy.test(rest[n.name.length])),
      );
      if (fits.length) {
        const best = fits.filter((n) => n.name.length === fits[0].name.length);
        const k = waiting.findIndex((id) => best.some((n) => n.id === id));
        const id = k < 0 ? best[0].id : waiting.splice(k, 1)[0];
        out += `@[${id}]`;
        i += 1 + best[0].name.length;
        continue;
      }
    }
    out += text[i++];
  }
  return out;
}

/** What someone has typed after the @ they are at, or null when they are not naming anybody. */
export function typedMention(text: string, caret: number): { from: number; query: string } | null {
  const from = text.lastIndexOf('@', caret - 1);
  if (from < 0 || (from && wordy.test(text[from - 1]))) return null;
  const query = text.slice(from + 1, caret);
  return /^[^\s@][^\n@]{0,39}$|^$/u.test(query) ? { from, query } : null;
}

/** The people a typed name can mean, those whose name starts with it first. */
export function findPeople<T extends Named>(query: string, people: T[]): T[] {
  const q = query.toLowerCase();
  const rank = (p: T) => {
    const name = p.name.toLowerCase();
    if (name.startsWith(q) || p.username?.toLowerCase().startsWith(q)) return 0;
    return name.split(' ').some((w) => w.startsWith(q)) ? 1 : 2;
  };
  return people
    .filter((p) => rank(p) < 2)
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
    .slice(0, 6);
}
