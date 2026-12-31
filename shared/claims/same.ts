/**
 * Whether two numbers are said about the same thing, and whether their signs can be compared. "The adsorption energy is
 * -1.24 eV" and "it binds with 1.24 eV" are one result, and no list of such words would ever be long enough. So this
 * looks the other way: it is sure only when no word is left that it doesn't know to be harmless.
 */
import { minusBefore, maySayDown, signIsUnclear } from './dashes.js';
import type { Around } from './heads.js';
import { isUnitName } from './units.js';

/** A number and what stands around it. */
export interface Said {
  text: string;
  /** Where the row begins, behind the caption of its table. */
  lead: number;
  start: number;
  end: number;
  /** In a table: its head, its row and its caption. */
  around: Around | null;
}

/** Words that say nothing about what a number is, nor about its sign. */
const NEUTRAL = new Set(
  (
    'the this that these those there here with from into onto over under between within without among along across through during until since when where while which what who whose whom why how ' +
    'and but not nor yet both each every all any some many more most much few less least other others another same such only also just even still again then than thus hence therefore however ' +
    'for our ours their theirs his her its your you they them she are was were been being has have had does did done can could may might must shall should will would let ' +
    'one two three four five six seven eight nine ten first second third last next final new old main total overall whole full single double ' +
    'value number result measurement measured measure determination determined determine estimate estimated analysis calculation calculated calculate computed compute simulation simulated fit fitted ' +
    'find found obtain obtained obtaining give given giving gives yield yielded get got gets see seen saw show shown report reported observe observed present presented using use used based take taken ' +
    'become became reach reached remain remained equal equals correspond corresponding amount amounts come comes lead leads provide provided have holds hold held set sets ' +
    'about around roughly nearly almost close approximately typical typically average mean median best central uncertainty error statistical systematic respectively ' +
    'table figure text section paper work study experiment sample data dataset run test case example set list row column parameter property properties quantity unit summary overview solution timing ' +
    'for per via because due after before already now today later well good clear clearly directly together combined agreement agree consistent compatible respective ' +
    'ambient condition week month day year hour minute date group patient people person baseline ' +
    'below above exceed exceeding ' +
    'chain lattice ensemble continuum physical point extrapolation limit isovector renormalized scale scheme'
  ).split(' '),
);
const stem = (w: string) =>
  w
    .toLowerCase()
    .replace(/(?<=\p{L}{3})(?:ies)$/u, 'y')
    .replace(/(?<=\p{L}{3}[^s])s$/u, '')
    .replace(/(?<=\p{L}{4})(?:ed|ing)$/u, '')
    .replace(/(?<=\p{L}{4})e$/u, '');
const HARMLESS = new Set([...NEUTRAL].map(stem));
/** These name a quantity, but beside another one they only say where it was measured: a gap at room temperature. */
const WHERE = new Set(['room', 'temperature', 'pressure', 'time'].map(stem));
/** The words of a stretch of text that may say what a number is. */
const words = (text: string) =>
  new Set([...text.matchAll(/(?<!\p{L})\p{L}{3,}/gu)].filter((m) => !isUnitName(m[0])).flatMap((m) => (HARMLESS.has(stem(m[0])) ? [] : stem(m[0]))));

const NUMBER = /\d[\d.,]*(?:\(\d[\d.]*\))*/g;
/** The sentence around a number. A text of a cited paper holds more than one. */
function sentence({ text, lead, start, end }: Said): [number, number] {
  let from = lead;
  for (const m of text.slice(lead, start).matchAll(/(?<!\b(?:Refs?|Eqs?|Figs?|Tabs?|Secs?|al|vs|cf|ca|approx|e\.g|i\.e))[.?!;]\s+(?=[\p{Lu}(\\])/gu))
    from = lead + m.index + m[0].length;
  const past = /[.?!;](?:\s+(?=[\p{Lu}(\\])|$)/u.exec(text.slice(end));
  return [from, past ? end + past.index : text.length];
}
/** All words that may speak about a number: its sentence, or its head, row and caption. */
function whole(n: Said): Set<string> {
  if (n.around) return words(`${n.text.slice(0, n.lead)} ${n.around.names}`);
  const [from, to] = sentence(n);
  return words(`${n.text.slice(from, n.start)} ${n.text.slice(n.end, to)}`);
}
/** The words beside it: from the number before it to the next one. */
function near(n: Said, only = false): Set<string> {
  if (n.around) {
    const own = words(n.around.names);
    return own.size ? own : words(n.text.slice(0, n.lead));
  }
  const [from, to] = sentence(n);
  const before = n.text.slice(Math.max(from, n.start - 120), n.start);
  const behind = n.text.slice(n.end, Math.min(to, n.end + 40)).split(/[,;:]|\d/)[0];
  const cuts = [...before.matchAll(NUMBER)].map((m) => m.index + m[0].length);
  // In "2.31 and 4.75 mV" the words stand before the first.
  for (const cut of [...cuts.reverse(), 0]) {
    const found = words(`${before.slice(cut)} ${behind}`);
    if (found.size || only) return found;
  }
  return words(behind);
}
const both = (a: Set<string>, b: Set<string>) => [...a].filter((w) => b.has(w)).length;
/** The sentence with its number taken out is the same on both sides. */
const copied = (a: Said, b: Said) => {
  if (a.around || b.around) return false;
  const [x, y] = [a, b].map((n) => {
    const [from, to] = sentence(n);
    return [n.text.slice(from, n.start).replace(/[-−–+]\s?$/, ''), n.text.slice(n.end, to)].map((s) => s.replace(/\s+/g, ' ').trim().toLowerCase()).join(' # ');
  });
  return x === y && /\p{L}{3}/u.test(x);
};

/** Two numbers that are called by the same name, or have the same words around them. */
export function sameThing(a: Said, b: Said, named: boolean): boolean {
  if (named || copied(a, b)) return true;
  const [x, y] = [near(a), near(b)];
  const n = both(x, y);
  if (n >= 2) return true;
  return n === 1 && (both(x, whole(b)) === x.size || both(y, whole(a)) === y.size);
}

/** Whether one of two numbers has lost its sign, and it isn't a word or a head that says it instead. */
export function signsClear(a: Said & { negative: boolean }, b: Said & { negative: boolean }, named: boolean): boolean {
  for (const n of [a, b]) {
    if (n.around?.sign || signIsUnclear(n.text, n.start) || minusBefore(n.text, n.start)) return false;
    if (!n.negative && maySayDown(n.text, n.start, n.end)) return false;
  }
  if (copied(a, b)) return true;
  const [x, y] = [whole(a), whole(b)];
  const more = (from: Set<string>, than: Set<string>) => [...from].some((w) => !than.has(w) && !WHERE.has(w));
  // Of a long sentence with g_T = -0.989 in it, only the words beside it can say something about it.
  const part = (n: Said, all: Set<string>) => (named && !n.around ? near(n, true) : all);
  return !more(part(a, x), y) && !more(part(b, y), x) && (named || both(x, y) > 0);
}
