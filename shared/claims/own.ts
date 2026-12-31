/**
 * Compares the numbers of a paper with each other, and with the papers it cites. It says what differs. It can't
 * tell which of two numbers is right, or whether a sentence is.
 */
import { finish } from '../pagetext.js';
import { Dec } from './decimal.js';
import { readText, type Reading } from './gate.js';
import { clashes, Lexicon, sayConcept, type Concept } from './lexicon.js';
import { compatible, compare, errSize, isCount, isOk, rankOf, sig, symbolKey, symbolsClash, totalError, type Quantity, type Verdict } from './quantities.js';
import { claimsOf, type Claim, type Passage, type SourceFile } from './sentences.js';
import { readAnyUnit } from './units.js';

/** What the auditor says, and a few things more that happen while people copy numbers. */
export type Said = Verdict | 'errors added without squares' | 'other digits' | 'other direction' | 'error not repeated';
export type Level = 'differs' | 'look' | 'fine';

const agrees = (said: Said) => rankOf(said as Verdict) >= 0 && isOk(said as Verdict);

export interface Found {
  id: string;
  claim: Claim;
  /** The number as the sentence gives it. */
  number: string;
  verdict: Said;
  level: Level;
  /** Where the paper says otherwise. */
  other?: { claim: Claim; number: string };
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
  /** The head of its column or its caption names a power of ten that the cell leaves out. */
  powered: boolean;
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

/** What says something about a cell: the caption, the name of its row, and the head of its column. */
const headsOf = (text: string, lead: number, start: number) => {
  const first = text.indexOf(';', lead);
  return [text.slice(0, lead), text.slice(lead, first < 0 || first > start ? start : first), text.slice(Math.max(lead, text.lastIndexOf(';', start)), start)];
};
const HEAD = /([^\s;:]{1,24})(?: [[(][^\])]{0,20}[\])])?: \(?$/;
function numbersIn(at: Place, reading: Reading, lead = 0): Num[] {
  at.count = reading.numbers.length;
  return reading.numbers.map((q, i) => {
    const start = q.start + lead;
    const head = q.symbol || HEAD.exec(at.text.slice(Math.max(lead, start - 60), start))?.[1] || '';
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
      powered: lead > 0 && !/10\^/.test(q.text) && headsOf(at.text, lead, start).some((h) => /10\^\{?[-−]?\d/.test(h)),
    };
  });
}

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

function judge(a: Num, b: Num): Said {
  const none = 'not in the source';
  const percent = !!b.q.unit?.percent && !a.q.unit && !isCount(a.q);
  // Most pairs have nothing to do with each other, and exact arithmetic on all of them would take long.
  const by = a.q.unit && b.q.unit ? (compatible(a.q.unit, b.q.unit) ? b.scale / a.scale : 1) : percent ? 0.01 : a.q.unit?.percent ? 100 : 1;
  const near = Math.abs(Math.abs(a.value) - Math.abs(b.value) * by) <= (a.last / 2 + b.error * by) * 1.01;
  if (!near && a.digits !== b.digits && !slipped(a.digits, b.digits)) return none;
  const [c, s] = [percent ? hundred(a.q) : a.q, b.q];
  const other = a.about && b.about && clashes(a.about, b.about);
  const verdict = compare(c, s);
  if (verdict === 'belongs to another quantity' || other) {
    const bare = compare({ ...c, symbol: '' }, { ...s, symbol: '' });
    return isOk(bare) ? 'belongs to another quantity' : none;
  }
  if (isOk(verdict)) {
    // Q² < 1 here and Q² > 1 there are two ranges. A limit of 4.5% is a result.
    if (c.bound && s.bound && c.bound !== s.bound) return a.digits.length > 1 || (!c.symbol && !s.symbol) ? 'other direction' : verdict;
    return verdict;
  }
  // The place that is compared with gives the value alone, or with a part of the error. That is no contradiction.
  if (verdict === 'different uncertainty' && c.errors.length > s.errors.length) {
    if (!s.errors.length) return 'error not repeated';
    if (s.errors.every((e) => c.errors.some((o) => o.plus.eq(e.plus) && o.minus.eq(e.minus)))) return 'exact';
  }
  if (verdict === 'different uncertainty' && c.errors.length === 1 && s.errors.length > 1) {
    const sum = s.errors.reduce((n, e) => n.add(errSize(e)), Dec.zero);
    if (sum.sub(errSize(c.errors[0])).abs().lte(c.quantum)) return 'errors added without squares';
  }
  const explicit = (q: Quantity) => /10\^|10⁻/.test(q.text);
  if (verdict === 'different power of ten' && c.value.sign === s.value.sign && ((a.powered && explicit(s)) || (b.powered && explicit(c))))
    return errorsLike(c, s) || !c.errors.length ? 'rounded' : 'different uncertainty';
  // The unit may stand in the head of a column or in the sentence before.
  if (verdict === 'different power of ten' && !c.unit !== !s.unit) return none;
  if (verdict === none || verdict.startsWith('inside')) {
    const units = !c.unit || !s.unit || (compatible(c.unit, s.unit) && c.unit.scale.eq(s.unit.scale));
    if (units && c.quantum.eq(s.quantum) && c.value.sign === s.value.sign && slipped(a.digits, b.digits) && errorsLike(c, s)) return 'other digits';
  }
  return verdict;
}
const isSymbol = (s: string) => /[_^\u0370-\u03ff]/.test(s) || (s.length > 0 && s.length < 3);

/** How much speaks for it that both numbers are about the same thing. Below 1 the likeness may be chance. */
function evidence(a: Num, b: Num, said: Said): number {
  const named = (a.about && b.about && !clashes(a.about, b.about)) || (!!a.symbol && a.symbol === b.symbol);
  const words = shared(a.at, b.at);
  const digits = said.startsWith('different power') ? a.digits.length : Math.min(a.digits.length, b.digits.length);
  const errors = a.q.errors.length > 0 && b.q.errors.length > 0;
  // Both have a name of their own, and the names are two.
  const apart = !named && isSymbol(a.symbol) && isSymbol(b.symbol) && symbolsClash(a.symbol, b.symbol);
  let sum = (named ? 1 : 0) + Math.min(words, 4) * 0.25 - (apart ? 0.75 : 0);
  if (said.startsWith('inside')) {
    // Two results with errors of their own are two results, and a bar as wide as its value holds everything.
    const wide = b.error > Math.abs(b.value) / 4;
    return !a.q.errors.length && !wide && (named || words >= 2) ? sum : 0;
  }
  // The same limit with the other sign is rarely chance.
  if (said === 'other direction') return sum + 0.75;
  if (said === 'other digits') return digits >= 3 ? sum + (errors ? 1 : 0) : 0;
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
}
/** The best answer that a pool of numbers has for one number. */
function lookUp(c: Num, pool: Iterable<Num>, least = 1): Answer {
  let best: Answer = { said: 'not in the source', score: 0 };
  let good: Answer | null = null;
  /** Something with the same unit, or without one like it, agrees. */
  let firm = false;
  for (const s of pool) {
    if (s === c) continue;
    const said = judge(c, s);
    if (said === 'not in the source') continue;
    if (agrees(said)) {
      // An error bar with the same number says more than a number alone.
      const alike = !c.q.unit === !s.q.unit;
      const score = (alike ? 20 : 10) - rankOf(said as Verdict) + (s.symbol && s.symbol === c.symbol ? 0.5 : 0) + (s.q.errors.length ? 0.2 : 0);
      if (!good || score > good.score) good = { said, other: s, score };
      firm ||= alike;
    } else if (!firm) {
      const inside = said.startsWith('inside') ? 0.5 : 0;
      const score = evidence(c, s, said) - inside;
      if (score >= least - inside && score > best.score) best = { said, other: s, score };
    }
  }
  // A cell of a table without a unit agrees with 138 GeV, but the text says 138 MeV.
  const both = best.other && c.q.unit && best.other.q.unit && (best.said === 'different unit' || best.said === 'different power of ten');
  return good && !(both && !firm && best.score >= 1.25) ? good : best;
}

// ---------------------------------------------------------------- what to say about it
function levelOf(said: Said, c: Num, s: Num): Level {
  switch (said) {
    case 'exact':
    case 'rounded':
    case 'converted':
    case 'combined errors':
      return 'fine';
    case 'different uncertainty':
      // A first analysis often has one error, and the final result has two.
      return c.q.errors.length > s.q.errors.length ? 'look' : 'differs';
    case 'different power of ten': {
      // Somewhere the paper may say "in units of 10^-10".
      const power = (n: Num) => /10\^|10⁻/.test(n.q.text);
      return !c.q.unit && !s.q.unit && power(c) !== power(s) ? 'look' : 'differs';
    }
    case 'different unit':
    case 'opposite sign':
    case 'other direction':
      return 'differs';
    case 'other digits':
      // 1.246 and 1.264 are a slip of the hand. 42(6) and 41(6) may be two fits.
      return c.q.errors.length && c.digits.length >= 3 && [...c.digits].filter((d, i) => d !== s.digits[i]).length === 2 ? 'differs' : 'look';
    case 'belongs to another quantity': {
      // g_A and g_T are two things. M and m_p may be one.
      const [a, b] = [c.symbol.split('_')[0].toLowerCase(), s.symbol.split('_')[0].toLowerCase()];
      return (c.about && s.about) || (a && a === b && symbolsClash(c.symbol, s.symbol)) ? 'differs' : 'look';
    }
    default:
      return 'look';
  }
}

const tail = (said: Said, c: Num, s: Num): string => {
  switch (said) {
    case 'different uncertainty':
      return ', with another error.';
    case 'error not repeated':
      return ', without an error.';
    case 'part of the error left out':
      return `, so a part of the error is missing in ${c.q.text}.`;
    case 'errors added without squares':
      return '. The errors were added as they are. Independent errors are added in squares.';
    case 'different unit':
      return ', in another unit.';
    case 'opposite sign':
      return ', with the opposite sign.';
    case 'different power of ten':
      return c.q.unit && s.q.unit && c.q.unit.name !== s.q.unit.name ? ', in another unit.' : ', with another power of ten.';
    case 'other digits':
      return ', with other digits.';
    case 'other direction':
      return ', as a limit in the other direction.';
    case 'limit quoted as a value':
      return ' as a limit and not as a value.';
    case 'inside the error bar, but not the reported value':
      return `. ${c.q.text} is inside that error bar, but it is not the same value.`;
    case 'belongs to another quantity': {
      const [a, b] = [c.about ? sayConcept(c.about) : c.q.symbol || c.symbol, s.about ? sayConcept(s.about) : s.q.symbol || s.symbol];
      return a && b && a !== b ? ` for ${b}, not for ${a}.` : ' for another quantity.';
    }
    default:
      return '.';
  }
};
/** "< 1.8" reads better than the number alone where the direction is what differs. */
const shown = (n: Num, said: Said) => (n.q.bound && /limit|direction/.test(said) ? `${n.q.bound} ` : '') + n.q.text;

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
const measured = (n: Num) => n.q.errors.length > 0 || !!n.q.unit;
/** A number like 0.913 or 12,345. It is compared, but nobody expects it to stand somewhere else too. */
const precise = (n: Num) => n.digits.length >= 3 && (n.q.quantum.cmp(Dec.one) < 0 || n.q.value.abs().cmp(Dec.of(1000)) >= 0);
const idOf = (n: Num) => `${n.at.claim!.file}:${n.at.claim!.from}:${n.q.start}`;

/** Every number of the claims, read once. */
export interface Numbers {
  of: Num[];
}
export function* readNumbers(claims: Claim[]): Generator<void, Numbers> {
  const of: Num[] = [];
  const lexicon = field.within(claims.map((c) => c.text.slice(c.lead)));
  for (let i = 0; i < claims.length; i++) {
    if (/\d/.test(claims[i].text)) of.push(...numbersOfClaim(claims[i], lexicon).filter((n) => measured(n) || precise(n)));
    if (i % 20 === 19) yield;
  }
  return { of };
}

/** Compares the abstract and the conclusion with the rest, and results in the text with each other. */
export function* checkingOwn({ of }: Numbers, names: Names = {}): Generator<void, Found[]> {
  const out: Found[] = [];
  const at = (n: Num) => n.at.claim!;
  const summary = (n: Num) => at(n).where === 'abstract' || at(n).where === 'conclusion';
  const body = of.filter((n) => !summary(n));
  const told = new Set<Num>();
  const tell = (c: Num, { said, other }: Answer) => {
    const level = other ? levelOf(said, c, other) : 'look';
    const found: Found = { id: idOf(c), claim: at(c), number: c.q.text, verdict: said, level, message: '' };
    const gives = `${placeName(at(c), names)} gives ${shown(c, said)}.`;
    if (other) {
      found.other = { claim: at(other), number: other.q.text };
      if (level !== 'fine') told.add(other);
    }
    if (level !== 'fine')
      found.message = other
        ? `${gives} ${placeName(at(other), names).replace(/^The (text|abstract|conclusion|discussion)$/, (all) => (at(other).where === at(c).where ? 'Another sentence there' : all))} gives ${shown(other, said)}${tail(said, c, other)}`
        : `${gives} It was not found anywhere else in the paper.`;
    out.push(found);
  };

  for (const c of of) {
    if (!summary(c)) continue;
    yield;
    const inBody = lookUp(c, body);
    if (agrees(inBody.said)) {
      tell(c, inBody);
      continue;
    }
    const rest = lookUp(
      c,
      of.filter((n) => summary(n) && at(n) !== at(c)),
    );
    if (inBody.other) tell(c, inBody);
    else if (rest.other) tell(c, rest);
    else if (measured(c) && !at(c).cites.length && !at(c).open) {
      // The same quantity with a value that is not alike at all.
      const same = body.find(
        (n) =>
          measured(n) &&
          !at(n).cites.length &&
          ((c.about && n.about && !clashes(c.about, n.about) && !!c.about.flavour === !!n.about.flavour) || (!!c.q.symbol && c.symbol === n.symbol)) &&
          !!c.q.errors.length === !!n.q.errors.length,
      );
      tell(c, { said: 'not in the source', other: undefined, score: 0 });
      if (same) {
        const last = out.at(-1)!;
        last.other = { claim: at(same), number: same.q.text };
        last.message = `${last.message} ${placeName(at(same), names)} gives ${same.q.text} for ${c.about ? `the ${sayConcept(c.about)}` : c.q.symbol}.`;
      }
    }
  }
  // In the text only what is very likely the same result is worth a word, because a paper has many numbers that look alike.
  // In a matrix or a long list nothing says what a number is.
  const plain = (n: Num) => at(n).where === 'table' || !!n.symbol || (n.at.count ?? 0) <= 8;
  for (const c of body) {
    if (!plain(c)) continue;
    if (at(c).where !== 'text' || at(c).cites.length || !c.q.errors.length || c.digits.length < 3 || told.has(c)) continue;
    yield;
    const answer = lookUp(
      c,
      of.filter((n) => at(n) !== at(c) && plain(n)),
      1.5,
    );
    if (answer.other && !told.has(answer.other) && !agrees(answer.said) && levelOf(answer.said, c, answer.other) === 'differs') tell(c, answer);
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
export type Library = Map<string, Num[]>;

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
    out.set(p.key, list);
  }
  return out;
}

/** Looks up each number of a sentence that cites a paper in the text of that paper. */
export function* checkingCited({ of }: Numbers, library: Library, names: Names = {}): Generator<void, Found[]> {
  const out: Found[] = [];
  const own = of.filter((n) => !n.at.claim!.cites.length);
  for (const c of of) {
    const claim = c.at.claim!;
    const keys = claim.cites.filter((k) => library.has(k));
    if (!keys.length) continue;
    yield;
    const pool = keys.flatMap((k) => library.get(k)!);
    // The sentence says that the number is from there, so less likeness is enough to name what stands there instead.
    const answer = lookUp(c, pool, 0.5);
    let level = answer.other ? levelOf(answer.said, c, answer.other) : 'look';
    if (level === 'differs' && answer.score < 1) level = 'look';
    const found: Found = { id: idOf(c), claim, number: c.q.text, verdict: answer.said, level, keys, message: '' };
    const called = (k: string) => names.paper?.(k) ?? k;
    if (level !== 'fine') {
      // "Our 1.246(28) agrees with [4]": the number is this paper's own.
      if (own.some((n) => !n.q.unit === !c.q.unit && agrees(judge(c, n)))) continue;
      if (!answer.other) {
        // Another paper of the same sentence may have it, and that one wasn't read.
        if (!measured(c) || keys.length < claim.cites.length) continue;
        const list = keys.map(called);
        const text = list.length > 1 ? `${list.slice(0, -1).join(', ')} or ${list.at(-1)}` : list[0];
        found.message = `You write ${c.q.text}. It was not found in the text of ${text}. It may be in a figure, or in another version.`;
      }
    }
    if (answer.other) {
      const from = answer.other.at.passage!;
      const [a, b] = [Math.max(0, answer.other.q.start - 220), Math.min(from.text.length, answer.other.q.end + 220)];
      const text = `${a ? '… ' : ''}${from.text.slice(a ? from.text.indexOf(' ', a) + 1 : 0, b)}${b < from.text.length ? ' …' : ''}`;
      found.source = { key: from.key, passage: from.id, text, number: answer.other.q.text, pdf: from.pdf };
      // Text from a PDF loses what is raised and lowered, so nothing there is certain.
      if (from.pdf && level === 'differs') found.level = level = 'look';
      if (level !== 'fine')
        found.message = `You write ${shown(c, answer.said)}. ${called(from.key)} gives ${shown(answer.other, answer.said)}${tail(answer.said, c, answer.other)}`;
    }
    out.push(found);
  }
  return out;
}
export const checkCited = (claims: Claim[], papers: CitedPaper[], names?: Names): Found[] =>
  finish(checkingCited(finish(readNumbers(claims)), finish(readLibrary(papers)), names));

export { claimsOf, finish, type Claim, type SourceFile };
