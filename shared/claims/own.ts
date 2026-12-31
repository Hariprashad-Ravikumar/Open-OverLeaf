/**
 * Compares the numbers of a paper with each other, and with the papers it cites. It says what differs. It can't
 * tell which of two numbers is right, or whether a sentence is.
 */
import { finish } from '../pagetext.js';
import { Dec } from './decimal.js';
import { readText, type Reading } from './gate.js';
import { around, type Around, type Power } from './heads.js';
import { clashes, Lexicon, type Concept } from './lexicon.js';
import {
  compatible,
  compare,
  errSize,
  isCount,
  isOk,
  inOneList,
  rankOf,
  sig,
  symbolKey,
  symbolsClash,
  totalError,
  type Quantity,
  type Unit,
  type Verdict,
} from './quantities.js';
import { plainCell, plainText, sameWords, sentenceAround, surelyAgree, surelyDiffer, turnsElsewhere, type Differs, type Plain } from './plain.js';
import { claimsOf, type Claim, type Passage, type SourceFile } from './sentences.js';
import { isCounted, looseUnit, maybeSame, readAnyUnit, samePhrase, sameUnit, type Loose } from './units.js';

/** What the auditor says, and a few things more that happen while people copy numbers. */
export type Said =
  | Verdict
  | 'errors added without squares'
  | 'other digits'
  | 'other direction'
  | 'error not repeated'
  | 'unit not read'
  | 'unit missing'
  | 'comma not clear'
  | 'power in the head'
  | 'power not clear';
export type Level = 'differs' | 'look' | 'fine';

const agrees = (said: Said) => rankOf(said as Verdict) >= 0 && isOk(said as Verdict);

export interface Found {
  id: string;
  claim: Claim;
  /** The number as the sentence gives it. */
  number: string;
  verdict: Said;
  level: Level;
  /** The digits of the number as they stand in the source, for a look. */
  quoted?: string;
  /** The place that it was compared with. */
  other?: { claim: Claim; number: string; quoted?: string };
  /** As far as it can be read both are the same, but one of them isn't written in a plain way. */
  alike?: boolean;
  /** What a cited paper says instead, with the number in the middle. */
  source?: { key: string; passage: string; text: string; number: string; pdf: boolean };
  /** The papers that were read for a number that a sentence takes from others. */
  keys?: string[];
  message: string;
}

// ---------------------------------------------------------------- numbers and where they stand
interface Num {
  q: Quantity;
  about: Concept | null;
  at: Place;
  /** The value, its last digit, its error and the size of its unit, less exact, to rule out most pairs quickly. */
  value: number;
  last: number;
  error: number;
  scale: number;
  digits: string;
  symbol: string;
  /** What stands behind it and may be its unit, or say what it counts: 63.7 kt, 1204 pictures. */
  loose: Loose | null;
  /** What the head of its column, the name of its row and the caption say, for a number in a table. */
  around: Around | null;
  /** The powers of ten that are said there and that the cell leaves out. */
  powers: Power[];
  /** The number behind it, for an error in a column of its own. */
  next?: Quantity;
  /** Its error stands in a bracket behind it, or it is the end of an interval: 58.3 (SD 9.4), 95% CI 6.9 to 10.5. */
  spread?: boolean;
  /** How it is written, when that is one of the plain ways. Read when it is asked for. */
  plain?: Plain | null;
}
interface Place {
  text: string;
  claim?: Claim;
  passage?: Passage & { key: string; pdf: boolean };
  words?: Set<string>;
  /** How many numbers it has. */
  count?: number;
}

const COMMON = new Set(
  (
    'this that with from have been were which when than then they their there these those between into over under also only such both each more most less about after before where while value ' +
    'values result results find found obtain obtained give gives given using used show shows shown table figure error errors statistical systematic uncertainty uncertainties respectively ' +
    'paper work study method data total mean average case first second our and the for are was'
  ).split(' '),
);
const wordsOf = (p: Place) =>
  (p.words ??= new Set([...p.text.toLowerCase().matchAll(/\p{L}{3,}/gu)].map((m) => m[0].replace(/(?<=\p{L}{3})s$/u, '')).filter((w) => !COMMON.has(w))));
const shared = (a: Place, b: Place) => {
  const other = wordsOf(b);
  let n = 0;
  for (const w of wordsOf(a)) if (other.has(w)) n++;
  return n;
};

/** The digits that were measured. The zeros at the end of 300 may only hold its place. */
const digitsOf = (q: Quantity) =>
  q.quantum.cmp(Dec.one) < 0
    ? q.value
        .abs()
        .n.toString()
        .replace(/^0+(?=\d)/, '')
    : sig(q.value);

const SPREAD = /^ ?\((?:±|(?:SD|SE|SEM|IQR|(?:\d\d(?:\.\d)?% )?CI)[ ,:=])/;
const INTERVAL = /\d\d(?:\.\d)?% (?:CI|confidence interval)[ :,=[(]*(?:[-−]?[\d.]+(?: to | ?[,–] ?))?$/;
const HEAD = /([^\s;:]{1,24})(?: [[(][^\])]{0,20}[\])])?: \(?$/;
function numbersIn(at: Place, reading: Reading, lead = 0): Num[] {
  at.count = reading.numbers.length;
  const table = at.claim?.where === 'table' || at.passage?.kind === 'table';
  const loose = reading.numbers.map((q) => (q.unit ? null : looseUnit(reading.text, q.end)));
  // In "15 and 25 kt" both are kilotons.
  for (let i = loose.length - 2; i >= 0; i--) {
    const [q, next] = [reading.numbers[i], reading.numbers[i + 1]];
    if (!q.unit && !loose[i] && loose[i + 1] && inOneList(reading.text.slice(q.end, next.start))) loose[i] = loose[i + 1];
  }
  // 95% CL, and the 1 in "W m-1".
  const name = (q: Quantity) =>
    (q.unit?.percent && !q.errors.length && /^ ?(?:C\.?[IL](?!\p{L})|confidence|credible)/u.test(reading.text.slice(q.end, q.end + 12))) ||
    /[\p{L}\p{N}] ?\p{L}{1,3}[-−]$/u.test(reading.text.slice(Math.max(0, q.start - 8), q.start));
  // In "1.23(4) and 5.61(4)\times10^{-3}" the power may be meant for both.
  const open: boolean[] = [];
  for (let i = reading.numbers.length - 2; i >= 0; i--) {
    const [q, next] = [reading.numbers[i], reading.numbers[i + 1]];
    open[i] = !hasPower(q) && (hasPower(next) || !!open[i + 1]) && inOneList(reading.text.slice(q.end, next.start));
  }
  return reading.numbers.flatMap((read, i) => {
    if (name(read)) return [];
    let q = read;
    // €63.7 is 63.7 €.
    const money = q.unit ? null : /(?:^|[\s(~≈=<>])([€$£])\s?$/.exec(reading.text.slice(Math.max(0, q.start - 4), q.start));
    if (money && !loose[i]?.unit.name.match(/^[kMG]$/)) q = { ...q, unit: readAnyUnit(` ${money[1]}`, 0)[0] };
    const start = q.start + lead;
    const head = q.symbol || HEAD.exec(at.text.slice(Math.max(lead, start - 60), start))?.[1] || '';
    const row = lead || (at.passage?.lead ?? 0);
    const said = table && start >= row ? around(at.text, row, start) : null;
    return {
      q: lead ? { ...q, start, end: q.end + lead } : q,
      about: reading.about[i],
      at,
      value: Number(q.value),
      last: Number(q.quantum),
      error: Number(totalError(q) ?? 0),
      scale: Number(q.unit?.scale ?? 1),
      digits: digitsOf(q),
      symbol: symbolKey(head),
      loose: q.unit || !loose[i] ? null : { ...loose[i]!, shown: loose[i]!.shown + lead },
      around: said,
      powers: said && !hasPower(q) ? said.powers : [],
      spread: !table && (SPREAD.test(reading.text.slice(q.end, q.end + 14)) || INTERVAL.test(reading.text.slice(Math.max(0, q.start - 40), q.start))),
      next: table && !q.errors.length ? reading.numbers[i + 1] : undefined,
      ...(open[i] && !table && { plain: null }),
    };
  });
}

/** The plain way that a number is written in, or null. */
export function plainOf(n: Num): Plain | null {
  if (n.plain !== undefined) return n.plain;
  const { claim, passage, text } = n.at;
  const read = (): Plain | null => {
    if (claim ? claim.where === 'table' : passage?.kind === 'table') {
      const cell = (claim ?? passage)!.cells?.find((c) => n.q.start >= c.from && n.q.start < c.to);
      return cell ? plainCell(text, n.q, cell) : null;
    }
    if (claim?.odd) return null;
    if (passage?.odd) {
      const [from, to] = sentenceAround(text, n.q.start, n.q.end);
      if (passage.odd.some(([a, b]) => a < to && from < b)) return null;
    }
    return plainText(text, n.q, n.loose?.shown ?? null);
  };
  return (n.plain = read());
}

/** The number itself says its power of ten. */
const hasPower = (q: Quantity) => /10\^|10[⁻¹²³⁴-⁹]|\d[eE][-−+]?\d|\d\)?[ -]?(?:thousand|million|billion|trillion)/i.test(q.text);

const field = new Lexicon();
/** The lead of a table row, its caption, is the same for each row. Its numbers are none of the row. */
const numbersOfClaim = (claim: Claim, lexicon: Lexicon) =>
  numbersIn({ text: claim.text, claim }, readText(claim.text.slice(claim.lead), readAnyUnit, lexicon), claim.lead);

// ---------------------------------------------------------------- one number against one other
const hundred = (q: Quantity): Quantity => ({
  ...q,
  value: q.value.scale(2),
  quantum: q.quantum.scale(2),
  errors: q.errors.map((e) => ({ ...e, plus: e.plus.scale(2), minus: e.minus.scale(2) })),
  total: q.total && q.total.scale(2),
});

/** One digit is another one, or two neighbors have changed places. */
function slipped(a: string, b: string): boolean {
  if (a.length !== b.length || a === b) return false;
  const off = [...a].flatMap((c, i) => (c === b[i] ? [] : i));
  return off.length === 1 || (off.length === 2 && off[1] === off[0] + 1 && a[off[0]] === b[off[1]] && a[off[1]] === b[off[0]]);
}
const errorsLike = (a: Quantity, b: Quantity) =>
  a.errors.length === b.errors.length && a.errors.every((e, i) => sig(e.plus) === sig(b.errors[i].plus) && sig(e.minus) === sig(b.errors[i].minus));

const percentOf = (a: Num, b: Num) => !!b.q.unit?.percent && !a.q.unit && !isCount(a.q);
/** Whether two sizes are the same within the last digit of one and the error of the other. It may say yes too often. */
function close(a: Num, b: Num): boolean {
  const [x, y] = [a.q.unit, b.q.unit];
  const by = x && y ? (a.scale !== b.scale && compatible(x, y) && x.rest === y.rest ? b.scale / a.scale : 1) : percentOf(a, b) ? 0.01 : x?.percent ? 100 : 1;
  return Math.abs(Math.abs(a.value) - Math.abs(b.value) * by) <= (a.last / 2 + b.error * by) * 1.01;
}

const letters = (s: string) => s.replace(/⟂/g, '⊥').replace(/[^\p{L}\p{N}⊥∥]/gu, '');
const inOrder = (s: string) => [...s].sort().join('');
/** T_c and Tc, w_0 and w(0), g_A^u and g^u_A are one name. A PDF loses what is lowered, and may part it: "T c", "gu−d A". */
function sameName(a: Num, b: Num): boolean {
  const [x, y] = [a, b].map((n) => letters(n.q.symbol || n.symbol));
  if (!x || !y) return false;
  if (inOrder(x) === inOrder(y)) return true;
  return (a.at.passage?.pdf ? endsWith(a, y, b) : false) || (b.at.passage?.pdf ? endsWith(b, x, a) : false);
}
/** Whether the words before a number in a PDF end with a name. What stands before the name ends too, or is the same on both sides, as in μ_0 H_c. */
function endsWith(at: Num, name: string, other: Num): boolean {
  const before = (n: Num) => n.at.text.slice(Math.max(0, n.q.start - 60), n.q.start).replace(/[^\p{L}\p{N}]+$/u, '');
  const text = before(at);
  let k = text.length;
  for (let left = name.length; left && k; k--) if (/[\p{L}\p{N}]/u.test(text[k - 1])) left--;
  if (inOrder(letters(text.slice(k))) !== inOrder(name)) return false;
  return !/[\p{L}\p{N}]/u.test(text[k - 1] ?? '') || letters(before(other)).endsWith(text[k - 1] + name);
}

const unitOf = (n: Num) => n.q.unit ?? n.loose?.unit ?? null;
/** All that a unit may mean. In mg/L·h the hour stands above the line or below. */
const readings = (u: Unit) => (u.also ? [u, u.also] : [u]);
const equalUnits = (a: Unit, b: Unit) => compatible(a, b) && a.scale.eq(b.scale);
/** Known, and every part of it was read. */
const clear = (n: Num) => !!n.q.unit && !n.q.unit.rest && !isCounted(n.q.unit);
/** What the two units say about each other. */
function units(a: Num, b: Num): 'missing' | 'known' | 'same' | 'unclear' {
  const [x, y] = [unitOf(a), unitOf(b)];
  if (!x || !y) {
    const [unit, without] = x ? [x, b] : [y, a];
    // The head has a unit that wasn't understood, or the caption names another one.
    if (!unit || !without.around) return 'missing';
    const { unit: head, caption } = without.around;
    if (head.state === 'unclear') return 'unclear';
    // What the power of ten in "in units of 10^19 cm^-3" goes with is read there.
    if ((head.state !== 'none' && head.state !== 'noted') || without.powers.some((p) => !p.caption || p.form === 'times')) return 'missing';
    return (caption.length ? !caption.some((u) => equalUnits(u, unit)) : head.state === 'noted') ? 'unclear' : 'missing';
  }
  if (x.also || y.also) {
    if (sameUnit(x, y)) return 'known';
    if (readings(x).some((u) => readings(y).some((v) => compatible(u, v)))) return 'unclear';
  }
  if (clear(a) && clear(b)) return !compatible(x, y) && maybeSame(x, y) ? 'unclear' : 'known';
  // Written with the same letters, whatever they mean. Of the same thing in other amounts, 42 cells/mL and 42 cells/µL, the rest is known.
  if (sameUnit(x, y) || samePhrase(a.loose?.phrase ?? '', b.loose?.phrase ?? '')) return 'same';
  return a.q.unit && b.q.unit && !x.rest && !y.rest && compatible(x, y) ? 'known' : 'unclear';
}
const bare = (q: Quantity): Quantity => ({ ...q, unit: null, symbol: '' });

/** The error of a value may stand in the next column: 5.27 & 0.03. */
function errorBeside(c: Quantity, s: Num): boolean {
  if (!s.next || !c.errors.length || c.errors.length > 1) return false;
  const by = c.unit && s.q.unit && compatible(c.unit, s.q.unit) ? s.q.unit.scale.div(c.unit.scale) : Dec.one;
  const { next } = s;
  if (next.errors.length || (next.unit && s.q.unit && !sameUnit(next.unit, s.q.unit))) return false;
  const least = c.quantum.mul(Dec.of('0.5'));
  return [c.errors[0].plus, c.errors[0].minus].every((e) => next.value.abs().mul(by).sub(e).abs().lte(least));
}

function judge(a: Num, b: Num): Said {
  const none = 'not in the source';
  // 0 V and 0 kg say nothing about each other.
  if ((a.value === 0 || b.value === 0) && unitOf(a) && unitOf(b) && !compatible(unitOf(a)!, unitOf(b)!)) return none;
  if (!a.q.loosePower !== !b.q.loosePower && a.digits === b.digits) return 'power not clear';
  const how = units(a, b);
  // The cell has a power of ten, and its head has one too.
  const twice = [a, b].some((n) => !n.powers.length && n.around?.powers.some((p) => !p.caption));
  if (how === 'unclear') {
    if (isOk(compare(bare(a.q), bare(b.q)))) return 'unit not read';
    const ways = (n: Num) => (n.q.unit ? readings(n.q.unit) : []).map((unit) => ({ ...n.q, unit, symbol: '' }));
    if (ways(a).some((c) => ways(b).some((s) => isOk(compare(c, s))))) return 'unit not read';
    // Words behind both, as in 17.4 points and 71.4 percentage points, may be no units at all.
    if (a.q.unit || b.q.unit) return none;
  }
  if (!a.powers.length !== !b.powers.length && a.digits === b.digits) {
    const said = b.powers.length ? judgePower(a, b, (q) => [a.q, q]) : judgePower(b, a, (q) => [q, b.q]);
    if (said) return said;
  }
  // Most pairs have nothing to do with each other, and exact arithmetic on all of them would take long.
  if (!close(a, b) && a.digits !== b.digits && !slipped(a.digits, b.digits)) return none;
  let [c, s] = [percentOf(a, b) ? hundred(a.q) : a.q, b.q];
  if (how === 'same')
    [c, s] = [
      { ...c, unit: null },
      { ...s, unit: null },
    ];
  const same = sameName(a, b);
  if (same)
    [c, s] = [
      { ...c, symbol: '' },
      { ...s, symbol: '' },
    ];
  // One letter may stand for two things, and then the words count.
  const other = a.about && b.about && clashes(a.about, b.about) && !(same && letters(a.q.symbol).length > 1);
  const verdict = compare(c, s);
  if (verdict === 'belongs to another quantity' || other)
    return isOk(compare({ ...c, symbol: '' }, { ...s, symbol: '' })) ? 'belongs to another quantity' : none;
  if (isOk(verdict)) {
    // Q² < 1 here and Q² > 1 there are two ranges. A limit of 4.5% is a result.
    if (twice) return 'power in the head';
    if (c.bound && s.bound && c.bound !== s.bound) return a.digits.length > 1 || (!c.symbol && !s.symbol) ? 'other direction' : verdict;
    return verdict;
  }
  // A 3 may be anything, and 2.67 of another unit is one of them.
  if (verdict === 'different unit' && a.digits !== b.digits && Math.min(a.digits.length, b.digits.length) < 2) return none;
  // The place that is compared with gives the value alone, or with a part of the error. That is no contradiction.
  if (verdict === 'different uncertainty' && c.errors.length > s.errors.length) {
    if (!s.errors.length) return errorBeside(c, b) ? 'exact' : 'error not repeated';
    if (s.errors.every((e) => c.errors.some((o) => o.plus.eq(e.plus) && o.minus.eq(e.minus)))) return 'exact';
  }
  if (verdict === 'different uncertainty' && c.errors.length === 1 && s.errors.length > 1) {
    const sum = s.errors.reduce((n, e) => n.add(errSize(e)), Dec.zero);
    if (sum.sub(errSize(c.errors[0])).abs().lte(c.quantum)) return 'errors added without squares';
  }
  if (verdict === 'different power of ten' && !c.unit === !s.unit) {
    // 1,246 may be 1.246.
    const [big, small] = c.value.abs().cmp(s.value.abs()) > 0 ? [c, s] : [s, c];
    if (/\d,\d{3}(?!\d)/.test(big.text) && !small.text.includes(',') && big.value.abs().eq(small.value.abs().scale(3))) return 'comma not clear';
  }
  // The unit may stand in the head of a column or in the sentence before.
  if (verdict === 'different power of ten' && !c.unit !== !s.unit) return none;
  if (verdict === none || verdict.startsWith('inside')) {
    const alike = !c.unit || !s.unit || (compatible(c.unit, s.unit) && c.unit.scale.eq(s.unit.scale));
    if (alike && c.quantum.eq(s.quantum) && c.value.sign === s.value.sign && slipped(a.digits, b.digits) && errorsLike(c, s)) return 'other digits';
  }
  return verdict;
}

const named = (a: Num, b: Num) => (!!a.about && !!b.about && !clashes(a.about, b.about)) || sameName(a, b);
/**
 * A cell under a head with a power of ten, against a number that is given in full. It agrees only when the head leaves
 * one way to read it, and never because of a power that the caption mentions for something else.
 */
function judgePower(full: Num, cell: Num, order: (cell: Quantity) => [Quantity, Quantity]): Said | null {
  const mine = unitOf(full);
  const heads = cell.powers.filter((p) => !p.caption);
  // "The rate is 4.52(8)" doesn't say what the head says.
  if (!hasPower(full.q) && !mine) return heads.length && isOk(compare(bare(full.q), bare(cell.q))) ? 'power in the head' : null;
  const given = unitOf(cell);
  let best: Said | null = null;
  let maybe = false;
  for (const p of cell.powers)
    for (const [e, usual] of p.form === 'times'
      ? [[p.by, true] as const]
      : ([
          [-p.by, p.form === 'held'],
          [p.by, false],
        ] as const)) {
      const up = (d: Dec) => d.scale(e);
      const q: Quantity = {
        ...cell.q,
        value: up(cell.q.value),
        quantum: up(cell.q.quantum),
        errors: cell.q.errors.map((x) => ({ ...x, plus: up(x.plus), minus: up(x.minus) })),
        total: cell.q.total && up(cell.q.total),
        unit: given ?? p.unit,
      };
      const known = clear(full) && !!q.unit && !q.unit.rest && !isCounted(q.unit) && !mine!.also && !q.unit.also;
      const unread = p.halfRead || cell.around?.unit.state === 'unclear' || (p.caption && !!given) || (!known && !!mine && !!q.unit && !sameUnit(mine, q.unit));
      const [c, s] = order(known ? q : { ...q, unit: null }).map((x) => ({ ...x, symbol: '', ...(!known && { unit: null }) }));
      const said = compare(c, s);
      const sure = usual && !unread && cell.powers.length === 1;
      if (isOk(said) && sure) return said === 'exact' ? 'rounded' : said;
      if (isOk(said)) maybe = true;
      else if (sure && said === 'different uncertainty')
        best = !s.errors.length && c.errors.length ? (errorBeside(c, cell) ? 'exact' : 'error not repeated') : said;
      else if (sure && said === 'opposite sign') best ??= said;
    }
  if (best || maybe || heads.length) return best ?? 'power in the head';
  // "Moduli in units of 10^-6 GPa" under a table with the digits of 3.18 MPa.
  return cell.powers.some((p) => p.form === 'times') && isOk(compare(bare(full.q), bare(cell.q))) ? 'power in the head' : null;
}
const isSymbol = (s: string) => /[_^\u0370-\u03ff]/.test(s) || (s.length > 0 && s.length < 3);

/** How much speaks for it that both numbers are about the same thing. Below 1 the likeness may be chance. */
function evidence(a: Num, b: Num, said: Said): number {
  const alike = named(a, b) || (!!a.symbol && a.symbol === b.symbol);
  const words = shared(a.at, b.at);
  const digits = said.startsWith('different power') ? a.digits.length : Math.min(a.digits.length, b.digits.length);
  const errors = a.q.errors.length > 0 && b.q.errors.length > 0;
  // Both have a name of their own, and the names are two.
  const apart = !alike && isSymbol(a.symbol) && isSymbol(b.symbol) && symbolsClash(a.symbol, b.symbol);
  let sum = (alike ? 1 : 0) + Math.min(words, 4) * 0.25 - (apart ? 0.75 : 0);
  if (said.startsWith('inside')) {
    // Two results with errors of their own are two results, and a bar as wide as its value holds everything.
    const wide = b.error > Math.abs(b.value) / 4;
    return !a.q.errors.length && !wide && (alike || words >= 2) ? sum : 0;
  }
  // The same limit with the other sign is rarely chance.
  if (said === 'other direction') return sum + 0.75;
  if (said === 'other digits') return digits >= 3 ? sum + (errors ? 1 : 0) : 0;
  if (said === 'power in the head' && digits >= 2) sum += 0.5;
  if (said === 'belongs to another quantity') return digits >= 3 || errors ? 1 + words * 0.25 : 0;
  if (digits >= 3) sum += digits >= 4 || errors ? 1 : 0.75;
  else if (digits === 2) sum += errors && errorsLike(a.q, b.q) ? 0.75 : errors ? 0.5 : 0.25;
  // 2.849(92)(25) is more like 2.849(92)(52) than like 2.849(68).
  return sum + (sum >= 1 && errors && a.q.errors.length === b.q.errors.length ? 0.4 : 0);
}

interface Answer {
  said: Said;
  other?: Num;
  score: number;
  /** Both are written in a plain way, so it is certain that they agree. */
  sure?: boolean;
}
const unitGroup = (n: Num) => (n.q.unit ? `${n.q.unit.massDim} ${n.q.unit.charge} ${n.q.unit.kind ?? ''}` : '');
type Sorted = { key: number; i: number }[];
/** Goes through a list that is sorted by its keys, from one key to another. */
function between(list: Sorted, from: number, to: number, take: (i: number) => void) {
  let [a, b] = [0, list.length];
  while (a < b) {
    const mid = (a + b) >> 1;
    if (list[mid].key < from) a = mid + 1;
    else b = mid;
  }
  for (; a < list.length && list[a].key <= to; a++) take(list[a].i);
}
/**
 * Numbers in the order of the paper, found by their digits or their size. A long paper has thousands, and comparing each
 * with each would take as many seconds. What `near` leaves out, `judge` would answer with "not in the source".
 */
export class Pool {
  private digits = new Map<string, number[]>();
  private sizes: Sorted = [];
  /** The same in one unit, for numbers that can be converted into each other. */
  private converted = new Map<string, Sorted>();
  /** With an error so large that it reaches far. */
  private wide: number[] = [];

  constructor(readonly all: Num[]) {
    all.forEach((n, i) => {
      const same = this.digits.get(n.digits);
      if (same) same.push(i);
      else this.digits.set(n.digits, [i]);
      const size = Math.abs(n.value);
      if (n.error > size / 10) return void this.wide.push(i);
      this.sizes.push({ key: size, i });
      if (!n.q.unit) return;
      const group = unitGroup(n);
      const list = this.converted.get(group) ?? [];
      if (!list.length) this.converted.set(group, list);
      list.push({ key: size * n.scale, i });
    });
    for (const list of [this.sizes, ...this.converted.values()]) list.sort((a, b) => a.key - b.key);
  }

  /** With the same digits, whatever the power of ten. */
  like = (c: Num) => (this.digits.get(c.digits) ?? []).map((i) => this.all[i]);

  near(c: Num): Num[] {
    const found = new Set<number>();
    const add = (i: number) => void found.add(i);
    const near = (i: number) => void (close(c, this.all[i]) && found.add(i));
    this.wide.forEach(near);
    this.digits.get(c.digits)?.forEach(add);
    // One digit is another one, or two have changed places.
    const d = c.digits;
    for (let k = 0; k < d.length && d.length < 40; k++) {
      for (let x = 0; x < 10; x++) this.digits.get(`${d.slice(0, k)}${x}${d.slice(k + 1)}`)?.forEach(add);
      if (k) this.digits.get(`${d.slice(0, k - 1)}${d[k]}${d[k - 1]}${d.slice(k + 1)}`)?.forEach(add);
    }
    const [size, reach] = [Math.abs(c.value), c.last * 0.6];
    const around = (list: Sorted | undefined, by: number) => list && between(list, ((size - reach) * by) / 1.12, ((size + reach) * by) / 0.88, near);
    around(this.sizes, 1);
    if (!c.q.unit) around(this.sizes, 100);
    if (c.q.unit?.percent) around(this.sizes, 0.01);
    if (c.q.unit) around(this.converted.get(unitGroup(c)), c.scale);
    return [...found].sort((a, b) => a - b).map((i) => this.all[i]);
  }
}

/** The best answer that a pool of numbers has for one number. */
function lookUp(c: Num, pools: Pool[], least = 1, among: (s: Num) => boolean = () => true): Answer {
  let best: Answer = { said: 'not in the source', score: 0 };
  let good: Answer | null = null;
  /** Something with the same unit, or without one like it, agrees. */
  let firm = false;
  for (const s of pools.flatMap((p) => p.near(c))) {
    if (s === c || !among(s)) continue;
    const said = judge(c, s);
    if (said === 'not in the source') continue;
    if (agrees(said)) {
      // An error bar with the same number says more than a number alone.
      const alike = !unitOf(c) === !unitOf(s);
      const sure = surelyAgree(plainOf(c), plainOf(s));
      const score = (sure ? 40 : alike ? 20 : 10) - rankOf(said as Verdict) + (s.symbol && s.symbol === c.symbol ? 0.5 : 0) + (s.q.errors.length ? 0.2 : 0);
      if (!good || score > good.score) good = { said, other: s, score, sure };
      firm ||= alike;
    } else if (!firm) {
      const inside = said.startsWith('inside') ? 0.5 : 0;
      const score = evidence(c, s, said) - inside;
      if (score >= least - inside && score > best.score) best = { said, other: s, score };
    }
  }
  // A cell of a table without a unit agrees with 138 GeV, but the text says 138 MeV.
  const both = best.other && unitOf(c) && unitOf(best.other) && /^(?:different unit|different power of ten|unit not read)$/.test(best.said);
  return good && (good.sure || !(both && !firm && best.score >= 1.25)) ? good : best;
}

/** The same digits with another power of ten, unit or sign, for a number that was not found: the place to look first, and no more than that. */
function alike(c: Num, pools: Pool[]): Answer | null {
  let best: Answer | null = null;
  const small = { errors: [], total: null };
  if (c.digits.length < 2) return null;
  for (const s of pools.flatMap((p) => p.like(c))) {
    const errors = c.q.errors.length > 0 && errorsLike(c.q, s.q);
    const words = shared(c.at, s.at);
    if (c.q.errors.length && s.q.errors.length && !errors) continue;
    if (!errors && c.digits.length < 3 && !words && !sameName(c, s)) continue;
    const [a, b] = [c, s].map((n) => ({ ...n.q, ...small, symbol: '', bound: '' as const }));
    const how = units(c, s);
    const equal = how !== 'known' || (compatible(a.unit!, b.unit!) && a.unit!.scale.eq(b.unit!.scale));
    const [x, y] = [a, b].map((q) => ({ ...q, unit: null }));
    const bareSaid = compare(x, y);
    // It is the same value, and only its error isn't there.
    const value = how === 'known' && !!c.q.errors.length !== !!s.q.errors.length && isOk(compare(a, b));
    if (how === 'unclear' && !isOk(bareSaid)) continue;
    const power = [c, s].some((n) => n.around?.powers.some((p) => !p.caption || p.form === 'times'));
    const said: Said =
      power && how !== 'unclear'
        ? 'power in the head'
        : value
          ? 'error not repeated'
          : how === 'unclear'
            ? 'unit not read'
            : !equal
              ? 'different unit'
              : isOk(bareSaid)
                ? 'unit missing'
                : bareSaid;
    if (
      !['power in the head', 'error not repeated', 'different unit', 'unit not read', 'unit missing', 'opposite sign', 'different power of ten'].includes(
        said,
      ) ||
      (said === 'unit missing' && !a.unit === !b.unit)
    )
      continue;
    const score = (errors ? 1 : 0) + words * 0.25 + (sameName(c, s) ? 1 : 0) + (said === 'different power of ten' ? 0 : 0.1);
    if (!best || score > best.score) best = { said, other: s, score };
  }
  return best;
}

// ---------------------------------------------------------------- what to say about it
const HOW: Partial<Record<Said, Differs>> = {
  'different uncertainty': 'another error',
  'different power of ten': 'another power',
  'different unit': 'another unit',
  'opposite sign': 'opposite sign',
  'other direction': 'other direction',
  'other digits': 'other digits',
};
type Sections = Map<string, Claim[]>;
const sectionOf = (c: Claim) => `${c.file}\n${c.where}\n${c.under ?? ''}`;
/** Only of text. A caption and a table stand by themselves. */
function sectionsOf(claims: Claim[]): Sections {
  const out: Sections = new Map();
  for (const claim of claims) {
    const key = sectionOf(claim);
    const list = out.get(key);
    if (list) list.push(claim);
    else out.set(key, [claim]);
  }
  return out;
}
/** What the paper says before the sentence of a number, in its paragraph and in all of its section. */
function before(n: Num, sections: Sections): { paragraph: string; section: string } {
  const claim = n.at.claim!;
  const all = (sections.get(sectionOf(claim)) ?? []).filter((c) => c.from < claim.from);
  const said = (list: Claim[]) => list.map((c) => c.text).join(' ');
  return { paragraph: said(all.filter((c) => c.part === claim.part)), section: said(all) };
}
/** The next sentence of the paragraph goes on from the number: "This error is only statistical." */
const GOES_BACK =
  /^\W*(?:this|that|these|those|it|its|here|however|but|yet|adding|including|after|before|from|with|without)(?!\p{L})|(?<!\p{L})(?:errors?|uncertaint\p{L}*|systematics?|statistical|correct\p{L}*|preliminary|magnitude|sign|updated|revised|final)(?!\p{L})/iu;
function takenBack(n: Num, sections: Sections): boolean {
  const claim = n.at.claim!;
  const next = (sections.get(sectionOf(claim)) ?? []).find((c) => c.from > claim.from && c.part === claim.part);
  return !!next && GOES_BACK.test(next.text);
}
/** Whether two numbers can be called different. Both have to be written in a plain way, about the same thing. */
function differs(said: Said, c: Num, s: Num, among: Num[], sections: Sections): boolean {
  const how = HOW[said];
  const [a, b] = [plainOf(c), plainOf(s)];
  if (!how || !surelyDiffer(a, b, how)) return false;
  // 1.246 and 1.264 are a slip of the hand. 42(6) and 41(6) may be two fits.
  if (how === 'other digits' && !(c.q.errors.length && c.digits.length >= 3 && [...c.digits].filter((d, i) => d !== s.digits[i]).length === 2)) return false;
  // The sentences before may have gone on to something else, unless a symbol says what the number is.
  const same = !!c.q.symbol && c.q.symbol === s.q.symbol;
  for (const n of [c, s]) {
    const claim = n.at.claim!;
    // A result of another paper, a figure of one sample, a section about another year.
    if (claim.cites.length || claim.where === 'caption' || claim.where === 'table' || claim.under) return false;
    const { paragraph, section } = before(n, sections);
    // A summary goes from one thing to the next, and there only a symbol can say what the number is.
    const text = claim.where === 'text';
    if (text && takenBack(n, sections)) return false;
    if (!same && /\S/.test(text ? paragraph : section)) return false;
    if ((text || !same) && turnsElsewhere(section)) return false;
  }
  // The paper has several values with this name, so the name doesn't say which one is meant.
  return !among.some((n) => {
    const p = n === s || n === c ? null : plainOf(n);
    return !!p && sameWords(p, b!) && !surelyAgree(p, a) && !surelyAgree(p, b);
  });
}

const digitsIn = (q: Quantity) => /\d[\d.,]*\d|\d/.exec(q.text)?.[0] ?? '';
const places = (text: string, digits: string) => [...text.matchAll(new RegExp(`(?<![\\d.])${digits.replace(/\./g, '\\.')}(?!\\d)`, 'g'))].map((m) => m.index);
const REACH = 45;
/** The words around a number as they stand in the source, so that nothing depends on how they were read here. */
export function quoteOf(n: Pick<Num, 'q' | 'at'>): { text: string; number: string } {
  const { claim, passage, text } = n.at;
  const row = claim?.where === 'table' || passage?.kind === 'table';
  const digits = digitsIn(n.q);
  const lead = row ? (claim?.lead ?? passage?.lead ?? 0) : 0;
  const tex = claim?.tex ?? (row ? passage?.row : undefined);
  const nth = digits ? places(text.slice(lead, n.q.start), digits).length : 0;
  const source = (tex ?? text.slice(lead)).replace(/\s+/g, ' ').trim();
  const found = digits ? places(source, digits) : [];
  // A macro may hold the number. Then the beginning of the sentence has to do.
  const at = tex !== undefined || !claim ? (found[Math.min(nth, found.length - 1)] ?? -1) : n.q.start - lead;
  const [from, to] = at < 0 ? [0, 2 * REACH] : [at - REACH, at + digits.length + REACH];
  const start = from <= 0 ? 0 : source.indexOf(' ', from) + 1;
  const cut = to >= source.length ? source.length : source.lastIndexOf(' ', to);
  const end = cut < at + digits.length ? source.length : cut;
  const begin = start > at && at >= 0 ? at : start;
  const number = at < 0 ? '' : (/^[\d.,]+(?:\([\d.]+\))*/.exec(source.slice(at))?.[0].replace(/[.,]+$/, '') ?? digits);
  return { text: `“${begin ? '… ' : ''}${source.slice(begin, end)}${end < source.length ? ' …' : ''}”`, number };
}

const tail = (said: Said, c: Num, s: Num): string => {
  switch (said) {
    case 'different uncertainty':
      return ', with another error.';
    case 'different unit':
      return ', in another unit.';
    case 'opposite sign':
      return ', with the opposite sign.';
    case 'different power of ten':
      return c.q.unit && s.q.unit && !equalUnits(c.q.unit, s.q.unit) ? ', in another unit.' : ', with another power of ten.';
    case 'other digits':
      return ', with other digits.';
    case 'other direction':
      return ', as a limit in the other direction.';
    default:
      return '.';
  }
};
/** What to look at. It says nothing about the paper, because the auditor may have misread it. */
const advice = (said: Said): string => {
  switch (said) {
    case 'exact':
    case 'rounded':
    case 'converted':
    case 'combined errors':
      return 'They may say the same, but not everything here could be read for sure.';
    case 'different uncertainty':
    case 'error not repeated':
    case 'part of the error left out':
    case 'errors added without squares':
      return 'Compare the errors.';
    case 'different unit':
    case 'unit not read':
    case 'unit missing':
      return 'Compare the units.';
    case 'opposite sign':
      return 'Compare the signs.';
    case 'different power of ten':
    case 'comma not clear':
    case 'power not clear':
    case 'power in the head':
      return 'Compare the powers of ten and the units.';
    case 'other direction':
    case 'limit quoted as a value':
      return 'Compare the limits.';
    case 'belongs to another quantity':
      return 'Compare what the numbers stand for.';
    default:
      return 'Compare the numbers.';
  }
};
const TABLE_TOO = ' Read the head and the caption of the table too.';
const inTable = (n: Num) => n.at.claim?.where === 'table' || n.at.passage?.kind === 'table';
const hint = (said: Said, c: Num, s: Num) => advice(said) + (inTable(c) || inTable(s) ? TABLE_TOO : '');
/** "< 1.8" reads better than the number alone where the direction is what differs. */
const shown = (n: Num, said: Said) => (said === 'other direction' ? `${n.q.bound} ` : '') + n.q.text;

export interface Names {
  /** The number that a label got in the last compile. */
  label?: (label: string) => string | undefined;
  /** What a cited paper is called: "Gupta et al. (2018)". */
  paper?: (key: string) => string | undefined;
}
function placeName(c: Claim, names: Names): string {
  if (c.where === 'abstract') return 'The abstract';
  if (c.where === 'conclusion') return c.open ? 'The discussion' : 'The conclusion';
  if (c.where === 'text') return 'The text';
  const number = c.label && names.label?.(c.label);
  if (c.where === 'table') return number ? `Table ${number}` : 'A table';
  return number ? `The caption of ${/^t/i.test(c.label!) ? 'Table' : 'Figure'} ${number}` : 'A caption';
}

/** What a paper reports: a number with an error or a unit. */
const measured = (n: Num) => n.q.errors.length > 0 || !!n.q.unit || !!n.spread;
/** A number like 0.913 or 12,345. It is compared, but nobody expects it to stand somewhere else too. */
const precise = (n: Num) => n.digits.length >= 3 && (n.q.quantum.cmp(Dec.one) < 0 || n.q.value.abs().cmp(Dec.of(1000)) >= 0);
const idOf = (n: Num) => `${n.at.claim!.file}:${n.at.claim!.from}:${n.q.start}`;

/** Every number of the claims, read once. */
export interface Numbers {
  of: Num[];
  /** Short ones without an error or a unit. They are only asked for when something was not found. */
  bare: Num[];
  /** All claims, for what stands around a number. */
  claims: Claim[];
}
export function* readNumbers(claims: Claim[]): Generator<void, Numbers> {
  const of: Num[] = [];
  const bare: Num[] = [];
  const lexicon = field.within(claims.map((c) => c.text.slice(c.lead)));
  for (let i = 0; i < claims.length; i++) {
    if (/\d/.test(claims[i].text)) for (const n of numbersOfClaim(claims[i], lexicon)) (measured(n) || precise(n) ? of : bare).push(n);
    if (i % 20 === 19) yield;
  }
  return { of, bare, claims };
}

/** Numbers that no finding speaks of, so that the page can say how many it passed over. */
export class LeftOut {
  /** In the abstract and the conclusion, without an error or a unit: an AUC of 0.87, 1204 pictures. */
  plain = 0;
  /** Beside a citation, but in a sentence without one too, so they look like results of this paper. */
  own = 0;
  /** Beside several citations, not found, and not all of those papers were read. */
  unread = 0;
}

/** Compares the abstract and the conclusion with the rest, and results in the text with each other. */
export function* checkingOwn({ of, bare, claims }: Numbers, names: Names = {}, left = new LeftOut()): Generator<void, Found[]> {
  const out: Found[] = [];
  const at = (n: Num) => n.at.claim!;
  const summary = (n: Num) => at(n).where === 'abstract' || at(n).where === 'conclusion';
  const body = new Pool(of.filter((n) => !summary(n)));
  const short = new Pool(bare);
  const summaries = new Pool(of.filter(summary));
  const told = new Set<Num>();
  const sections = sectionsOf(claims);
  /** When one of two numbers also stands somewhere else, the paper has both, and may mean both. */
  const elsewhere = (c: Num, s: Num) => {
    const another = (n: Num) => [c, s].every((m) => n.at !== m.at || n.q.start !== m.q.start);
    return of.some((n) => another(n) && (agrees(judge(c, n)) || agrees(judge(s, n))));
  };
  const tell = (c: Num, { said, other, sure }: Answer) => {
    const both = !!other && (summary(c) || summary(other)) && differs(said, c, other, of, sections) && !elsewhere(c, other);
    const level = sure ? 'fine' : both ? 'differs' : 'look';
    const found: Found = { id: idOf(c), claim: at(c), number: c.q.text, verdict: said, level, message: '' };
    const place = placeName(at(c), names);
    // "Rose by 12.4%" and "fell by 12.4%" have the same digits and say the opposite.
    const turned = !!other && level === 'look' && (plainOf(c)?.way ?? 0) * (plainOf(other)?.way ?? 0) < 0;
    if (other) {
      found.other = { claim: at(other), number: other.q.text };
      if (level !== 'fine') told.add(other);
      const there =
        at(other) !== at(c) && at(other).where === at(c).where && !/^(?:table|caption)$/.test(at(c).where)
          ? 'Another sentence there'
          : placeName(at(other), names);
      if (level === 'differs') found.message = `${place} gives ${shown(c, said)}. ${there} gives ${shown(other, said)}${tail(said, c, other)}`;
      else if (level === 'look') {
        found.message = `${place} has ${quoteOf(c).text}. ${there} has ${quoteOf(other).text}. ${turned ? 'One says up and the other down. Compare which way it goes.' : hint(said, c, other)}`;
        [found.quoted, found.other.quoted] = [quoteOf(c).number, quoteOf(other).number];
      }
    } else {
      found.message = `${place} has ${quoteOf(c).text}. No match for it was found in the rest of the paper.`;
      found.quoted = quoteOf(c).number;
    }
    if (agrees(said) && level === 'look' && !turned) found.alike = true;
    out.push(found);
  };

  for (const c of of) {
    if (!summary(c)) continue;
    yield;
    const inBody = lookUp(c, [body]);
    if (agrees(inBody.said)) {
      tell(c, inBody);
      continue;
    }
    const rest = lookUp(c, [summaries], 1, (n) => at(n) !== at(c));
    if (inBody.other) tell(c, inBody);
    else if (rest.other) tell(c, rest);
    else if (!measured(c)) left.plain++;
    else if (!at(c).cites.length && !at(c).open) {
      // The same quantity with a value that is not alike at all.
      const same = body.all.find(
        (n) =>
          measured(n) &&
          !at(n).cites.length &&
          ((c.about && n.about && !clashes(c.about, n.about) && !!c.about.flavour === !!n.about.flavour) || (!!c.q.symbol && c.symbol === n.symbol)) &&
          !!c.q.errors.length === !!n.q.errors.length,
      );
      const like = same ? undefined : alike(c, [body, short]);
      tell(c, like?.other ? like : { said: 'not in the source', score: 0 });
      if (same) {
        const last = out.at(-1)!;
        last.other = { claim: at(same), number: same.q.text, quoted: quoteOf(same).number };
        last.message += ` ${placeName(at(same), names)} has ${quoteOf(same).text}, and that may be about the same thing.`;
      }
    }
  }
  left.plain += bare.filter((n) => summary(n) && !n.q.bound && (n.q.quantum.cmp(Dec.one) < 0 || Math.abs(n.value) >= 100)).length;
  // In the text only what is very likely the same result is worth a word, because a paper has many numbers that look alike.
  // In a matrix or a long list nothing says what a number is.
  const plain = (n: Num) => at(n).where === 'table' || !!n.symbol || (n.at.count ?? 0) <= 8;
  const everywhere = new Pool(of.filter(plain));
  for (const c of body.all) {
    if (!plain(c)) continue;
    if (at(c).where !== 'text' || at(c).cites.length || !c.q.errors.length || c.digits.length < 3 || told.has(c)) continue;
    yield;
    const answer = lookUp(c, [everywhere], 1.5, (n) => at(n) !== at(c));
    if (answer.other && !told.has(answer.other) && !agrees(answer.said) && differs(answer.said, c, answer.other, [], sections)) tell(c, answer);
  }
  return out;
}

export const checkOwn = (claims: Claim[], names?: Names): Found[] => finish(checkingOwn(finish(readNumbers(claims)), names));

// ---------------------------------------------------------------- against the papers that are cited
export interface CitedPaper {
  key: string;
  pdf: boolean;
  passages: Passage[];
}
export type Library = Map<string, Pool>;

export function* readLibrary(papers: CitedPaper[]): Generator<void, Library> {
  const out: Library = new Map();
  for (const p of papers) {
    const list: Num[] = [];
    const lexicon = field.within(p.passages.map((x) => x.text));
    for (const passage of p.passages) {
      if (/\d/.test(passage.text))
        list.push(...numbersIn({ text: passage.text, passage: { ...passage, key: p.key, pdf: p.pdf } }, readText(passage.text, readAnyUnit, lexicon)));
      yield;
    }
    out.set(p.key, new Pool(list));
  }
  return out;
}

/** Looks up each number of a sentence that cites a paper in the text of that paper. */
export function* checkingCited({ of }: Numbers, library: Library, names: Names = {}, left = new LeftOut()): Generator<void, Found[]> {
  const out: Found[] = [];
  const own = new Pool(of.filter((n) => !n.at.claim!.cites.length));
  /** The sentence gives the number of the other paper too, so it compares the two itself. */
  const beside = (c: Num, there: Num) => of.some((n) => n !== c && n.at.claim === c.at.claim && agrees(judge(n, there)));
  for (const c of of) {
    const claim = c.at.claim!;
    const keys = claim.cites.filter((k) => library.has(k));
    if (!keys.length) continue;
    yield;
    const pools = keys.map((k) => library.get(k)!);
    // The sentence says that the number is from there, so less likeness is enough to name what stands there instead.
    const answer = lookUp(c, pools, 0.5);
    // It never says that they differ. Another paper has samples, signs and conditions of its own.
    const level: Level = answer.sure ? 'fine' : 'look';
    let mine = false;
    const found: Found = { id: idOf(c), claim, number: c.q.text, verdict: answer.said, level, keys, message: '' };
    const called = (k: string) => names.paper?.(k) ?? k;
    if (level !== 'fine') {
      // "Our 1.246(28) agrees with [4]": the number is this paper's own. Without anything like it in [4] there is nothing to say.
      mine = own.near(c).some((n) => !n.q.unit === !c.q.unit && agrees(judge(c, n)));
      if (mine && (!answer.other || beside(c, answer.other))) {
        if (measured(c)) left.own++;
        continue;
      }
      if (!answer.other) {
        if (!measured(c)) continue;
        // Another paper of the same sentence may have it, and that one wasn't read.
        if (keys.length < claim.cites.length) {
          left.unread++;
          continue;
        }
        const list = keys.map(called);
        const text = list.length > 1 ? `${list.slice(0, -1).join(', ')} or ${list.at(-1)}` : list[0];
        found.message = `You write ${quoteOf(c).text}. No match for it was found in the text of ${text}. It may be in a figure, or in another version.`;
        found.quoted = quoteOf(c).number;
      }
    }
    if (answer.other) {
      const from = answer.other.at.passage!;
      const said = from.kind === 'table' ? from.row : undefined;
      const [a, b] = [Math.max(0, answer.other.q.start - 220), Math.min(from.text.length, answer.other.q.end + 220)];
      const text = `${a ? '… ' : ''}${from.text.slice(a ? from.text.indexOf(' ', a) + 1 : 0, b)}${b < from.text.length ? ' …' : ''}`;
      // The row of a table as it stands, and not with the heads and units that were read for it.
      found.source = { key: from.key, passage: from.id, text: said ?? text, number: said ? quoteOf(answer.other).number : answer.other.q.text, pdf: from.pdf };
      if (level === 'look') {
        found.message = `You write ${quoteOf(c).text}. The text of ${called(from.key)}, as it was read here, has ${quoteOf(answer.other).text}. ${hint(answer.said, c, answer.other)}${mine ? ` The same number may stand in a sentence without a citation, so it may be your own.` : ''}`;
        found.quoted = quoteOf(c).number;
        if (agrees(answer.said)) found.alike = true;
      }
    }
    out.push(found);
  }
  return out;
}
export const checkCited = (claims: Claim[], papers: CitedPaper[], names?: Names): Found[] =>
  finish(checkingCited(finish(readNumbers(claims)), finish(readLibrary(papers)), names));

export { claimsOf, finish, type Claim, type SourceFile };
