/**
 * Reads physical quantities out of text and decides whether a claimed number is the reported one.
 * This is `quantities.py` of the AI Research Auditor (MIT), line by line.
 *
 * `1.246(28)` and `1.246(11)` look alike to a language model, and so do 0.84 fm and 0.84 fm².
 * The rules here are arithmetic:
 *
 * - a claim may round the source, but only to the digits it writes down
 * - a claim may change units (fm and GeV⁻¹ are related through ħc)
 * - a claim may merge separate errors in quadrature
 * - a claim may not pick a different value because it falls inside the error bar
 */
import { endsWithNumber, settleDashes } from './dashes.js';
import { Dec, larger, smaller } from './decimal.js';
import { rx } from './pattern.js';

const HBARC_MEV_FM = Dec.of('197.3269804'); // CODATA 2018

// ---------------------------------------------------------------- units

/** A unit as a scale times a power of MeV. `charge` marks e·cm and friends. */
export interface Unit {
  name: string;
  scale: Dec;
  massDim: number;
  charge: boolean;
  percent: boolean;
  /** What it measures, for units that are not a power of energy. */
  kind?: string;
  /** A part of it that was not read, as in GeV/nucleon. */
  rest?: string;
  /** What it is when it is read the other way: in mg/L·h the hour may stand above the line or below. */
  also?: Unit;
}
export const compatible = (a: Unit, b: Unit) => a.massDim === b.massDim && a.charge === b.charge && a.kind === b.kind;

const ENERGY: Record<string, Dec> = { eV: Dec.of('1e-6'), keV: Dec.of('1e-3'), MeV: Dec.one, GeV: Dec.of(1000), TeV: Dec.of(1000000) };
const LENGTH: Record<string, Dec> = { fm: Dec.one, cm: Dec.of('1e13'), nm: Dec.of('1e6') };
const UNIT = rx(
  String.raw`[ \u00a0]*(?<e>\|?e\|?[ ·*]*)?(?<u>keV|MeV|GeV|TeV|eV|fm|cm|nm)(?![A-Za-z])` +
    String.raw`(?:\/c(?:\^?2|²)?)?(?:\^?\{?(?<p>[-−]?\d)\}?|(?<sup>⁻?[¹²³⁴]))?`,
  'y',
);
const PERCENT = rx(String.raw`[ \u00a0]*(?:\\?%|percent\b|per cent\b)`, 'y');
const RAISED = '⁻¹²³⁴⁵⁶⁷⁸⁹⁰';
export const lowered = (s: string) => s.replace(/[⁻¹²³⁴⁵⁶⁷⁸⁹⁰]/g, (c) => '-1234567890'[RAISED.indexOf(c)]);

export const matchAt = (re: RegExp, text: string, pos: number) => {
  re.lastIndex = pos;
  return re.exec(text);
};

export function readUnit(text: string, pos: number): [Unit | null, number] {
  const pct = matchAt(PERCENT, text, pos);
  if (pct) return [{ name: '%', scale: Dec.of('0.01'), massDim: 0, charge: false, percent: true }, pos + pct[0].length];
  const m = matchAt(UNIT, text, pos);
  if (!m) return [null, pos];
  const { e, u, p, sup } = m.groups!;
  const power = p ? Number(p.replace('−', '-')) : sup ? Number(lowered(sup)) : 1;
  const [scale, massDim] = ENERGY[u] ? [ENERGY[u].pow(power), power] : [LENGTH[u].div(HBARC_MEV_FM).pow(power), power && -power];
  const name = (e ? 'e ' : '') + u + (power !== 1 ? `^${power}` : '');
  return [{ name, scale, massDim, charge: !!e, percent: false }, pos + m[0].length];
}

// ---------------------------------------------------------------- quantities

export interface Err {
  plus: Dec;
  minus: Dec;
  label: string;
}
export const errSize = (e: Err) => larger(e.plus, e.minus);
const inQuadrature = (list: Dec[]) => (list.length === 1 ? list[0].abs() : list.reduce((sum, d) => sum.add(d.mul(d)), Dec.zero).sqrt());

/** One number as written, with its errors, unit and the symbol it was assigned to. */
export interface Quantity {
  value: Dec;
  /** Size of one unit in the last written digit. */
  quantum: Dec;
  errors: Err[];
  /** Quoted total error, if the paper gives one. */
  total: Dec | null;
  unit: Unit | null;
  symbol: string;
  text: string;
  start: number;
  end: number;
  /** For limits. */
  bound: '' | '<' | '>';
  approx: boolean;
  /** Its power of ten may belong to the error alone: 15.2 ± 3.1 × 10^-1. */
  loosePower?: boolean;
}

export const totalError = (q: Quantity): Dec | null => (q.errors.length ? (q.total ?? inQuadrature(q.errors.map(errSize))) : null);
export const isCount = (q: Quantity) => !q.errors.length && !q.unit && q.quantum.cmp(Dec.one) >= 0 && q.value.abs().cmp(Dec.of(100)) < 0;

const NUM = String.raw`\d+(?:[,\u2009 ](?=\d{3}(?!\d)))?\d*(?:\.\d+)?|\.\d+`;
const SIGN = String.raw`(?:(?<![\w)\]}.])[-−–+]\s?)?`;
const label = (n: number) =>
  String.raw`(?:\s*[_^](?:\{\(?(?<l${n}>[A-Za-zχ][A-Za-z ,.+\/ε-]*)\)?\}|(?<k${n}>[A-Za-zχ]{1,12}))` +
  String.raw`|\s*\[(?<m${n}>[A-Za-z]{3,5})\]|\s*\((?<n${n}>stat|sys|syst|total|tot)\.?\))?`;
const PAREN = [1, 2, 3, 4, 5, 6, 7].map((n) => String.raw`(?:\s?\((?<e${n}>\d+(?:\.\d+)?)\)` + label(n)).join('') + ')?'.repeat(7);
const POW = String.raw`(?:\s*(?:[×x*]|·)\s*10\^?\{?(?<x>[-−+]?\s?\d+|[⁻]?[¹²³⁴⁵⁶⁷⁸⁹⁰]+)\}?)`;

// Some papers append the total in square brackets, as in 1.4555(47)(32)[57].
const TOTAL = String.raw`(?:(?<=[)a-z}])\s?\[(?<total>\d+(?:\.\d+)?)\](?!\s*[,;.]?\s*\[))?`;
const TOTAL_FIRST = String.raw`(?:\s?\[(?<total0>\d+(?:\.\d+)?)\]\s?_\{?tot\}?(?=\s?\())?`;
const PLAIN = rx(`(?<v>${SIGN}(?:${NUM}))${TOTAL_FIRST}${PAREN}${TOTAL}${POW}?`, 'g');
const PMS = [1, 2, 3].map((n) => String.raw`(?:\s*(?:±|\+\/-|\+-)\s*(?<e${n}>${NUM})` + label(n)).join('') + ')?)?)';
// Python writes these two as one pattern with a condition: a bracket that opens before the value has to close after the error.
const PM_IN = rx(String.raw`(?<open>[(\[]\s*)(?<v>${SIGN}(?:${NUM}))${PMS}\s*[)\]](?:${POW})?`, 'g');
const PM = rx(`(?<v>${SIGN}(?:${NUM}))${PMS}(?:${POW})?`, 'g');
const ASYM = rx(
  String.raw`(?<v>${SIGN}(?:${NUM}))\s*(?:\^\{?\+\s*(?<up>${NUM})\}?\s*_\{?[-−]\s*(?<dn>${NUM})\}?` +
    String.raw`|_\{?[-−]\s*(?<dn2>${NUM})\}?\s*\^\{?\+\s*(?<up2>${NUM})\}?)(?:${POW})?`,
  'g',
);
const BARE_POW = rx(String.raw`(?<![\w.])(?<s>[-−]?)10\^?\{?(?<x>[-−]\s?\d+|⁻[¹²³⁴⁵⁶⁷⁸⁹⁰]+)\}?`, 'g');

/** Numbers that name something rather than measure it. */
const NOT_A_QUANTITY = rx(
  String.raw`(?:\b(?:Tables?|Figs?\.?|Figures?|Secs?\.?|Sections?|Eqs?\.?|Equations?|Refs?\.?|Appendix|Chapter|` +
    String.raw`arXiv:?|Phase|Run|Step|version|No\.|SU|SO|SL|U|O|Ref|p\.|pp\.|Vol\.)\s*\(?~?\s*(?:\d+(?:\.\d+)*[a-z]?\)?(?:\s*(?:,|and|–|-)\s*)?)+)` +
    String.raw`|\[\s*\d+(?:\s*[,–\-]\s*\d+)*\s*\]` +
    String.raw`|N_\{?[fF]\}?\s*=\s*\d(?:\s*\+\s*\d)*|\b\d\s?\+\s?1(?:\s?\+\s?1)?(?![\d.])` +
    String.raw`|\b\d+\^\{?[34]\}?(?:\s*×\s*\d+)?|\b\d+\s*×\s*\d+(?!\^|\d|\.)` +
    String.raw`|\b\d{4}\.\d{4,5}(?:v\d+)?\b|\b(?:19[89]\d|20[0-3]\d)\b(?!\s*(?:MeV|GeV|fm|\())` +
    String.raw`|(?<=[A-Za-z])\d+|[_^]\{?[-−+]?\d+\}?` +
    String.raw`|\bg\s?[-−–]\s?2\b` + // the muon's g-2 is a name
    String.raw`|(?:(?<=[a-z] )|^)\(\d{1,3}\)(?=[\s.,;:]|$)`, // "our result (61)" points at an equation
  'g',
);
const SYMBOL_BEFORE = rx(String.raw`(?<s>[A-Za-zα-ωΑ-Ωℓ⟨|][^\s=≈≃~<>≤≥±;:,]{0,40}(?:\s?[\/_^][^\s=]{1,20})?)\s*(?:=|≈|≃|~|≡|<|>|≤|≥|≲|≳)\s*$`);
// The last words are not in the auditor.
const BOUND_BEFORE = rx(
  String.raw`(\bno more than|\bno less than|<|≤|≲|>|≥|≳|\bless than|\bbelow|\bat most|\bup to|\bmore than|\babove|\bat least|\bexceeds?|\bexceeding|\bunder|\bover)\s*$`,
);
const APPROX_BEFORE = rx(String.raw`(~|≈|≃|\babout|\baround|\broughly|\bapproximately|\bnearly|\bapprox\.?)\s*$`);
const LIST_GAP = rx(String.raw`^\s*(,|–|-|to|and|, and|or|,? respectively)?\s*$`);
const ABOVE = ['>', '≥', '≳', 'more than', 'above', 'at least', 'no less than', 'exceed', 'exceeds', 'exceeding', 'over'];
const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const WORD = rx(String.raw`\b(${WORDS.slice(2).join('|')})\b`, 'gi');

const ANY_WORD = new RegExp(WORDS.slice(2).join('|'), 'i');

const dec = (s: string) => Dec.of(s.replace(/[−–]/g, '-').replace(/[,\u2009\s]/g, ''));
const powerOf = (s: string | undefined) => (s ? Number(lowered(s).replace('−', '-').replace(/\s/g, '')) : 0);
const quantumOf = (s: string) => (s.includes('.') ? Dec.one.scale(-s.split('.')[1].length) : Dec.one);

function normLabel(s: string | undefined): string {
  const t = (s ?? '').trim().toLowerCase();
  return ['stat', 'sys', 'tot'].find((k) => t.startsWith(k)) ?? t;
}
const labelIn = (g: Record<string, string | undefined>, n: number) => normLabel(g[`l${n}`] || g[`k${n}`] || g[`m${n}`] || g[`n${n}`]);

// The auditor reads none of these.
/** 6.37 million parameters. */
const LARGE_WORDS: Record<string, number> = { thousand: 3, million: 6, billion: 9, trillion: 12 };
const LARGE = rx(String.raw`[ \u00a0-]?(thousand|million|billion|trillion)(?!\p{L})`, 'iy');
/** 1.6e-19 */
const E_POWER = rx(String.raw`[eE]([-−+]?\d{1,3})(?![\d\p{L}]|\.\d)`, 'y');
/** An error behind the unit, or with a power of its own: 12.3 s ± 0.4 s, 1.52 × 10^-4 ± 3 × 10^-6. */
const ERROR_BEHIND = rx(String.raw`\s*(?:±|\+\/-|\+-)\s*(?<e>${NUM})(?:${POW})?`, 'y');
/** (1.52^{+0.04}_{-0.03}) × 10^-4, and (1.52 ± 0.03) 10^-4. */
const POWER_BEHIND = rx(String.raw`(?<close>[)\]])?\s*(?:[×x*·]\s*)?10(?:\^\{?(?<x>[-−+]?\s?\d+)\}?|(?<sup>⁻?[¹²³⁴⁵⁶⁷⁸⁹⁰]+))`, 'y');
const MINUS_BEFORE = /((?:^|[\s(=≈≃~<>≤≥:;|])\s*)[-−–]\s?$/u;
/** `0,532` and `5,27(3)` are decimals. A comma in another number may part thousands or a list, and stays. */
const COMMA = /(?<![\d.,])(?:0,(?=\d{2,}(?!\d*,\d))|0,(?=\d(?!\d*[,\d]))|[1-9]\d*,(?=(?:\d{1,2}|\d{4,})\s?(?:\(\d+\)|±)))/g;
const GROUPS = /(?<![\d.,])[1-9]\d{0,2}(?:(?:,\d{3}){2,}|(?:[ \u2009]\d{3}){2,})(?![\d,.])/g;
function settleCommas(text: string, unitAt: typeof readUnit): string {
  // The zeros in front take the place of the signs between the groups: 6,370,000.
  const whole = text.replace(GROUPS, (all) => all.replace(/\D/g, '').padStart(all.length, '0'));
  if (!whole.includes(',')) return whole;
  return whole.replace(COMMA, (all: string, at: number) => {
    const next = at + all.length;
    // One digit may be the next one of a list: n = 0,1.
    if (all === '0,' && !/\d/.test(text[next + 1] ?? '') && !/^\d\s?(?:\(\d|±)/.test(text.slice(next, next + 5)) && !unitAt(text, next + 1)[0]) return all;
    return `${all.slice(0, -1)}.`;
  });
}

/** All matches of the patterns, in order, none over another. */
function* both(text: string, ...res: RegExp[]): Generator<RegExpExecArray> {
  const next = res.map((re) => matchAt(re, text, 0));
  for (;;) {
    let first = -1;
    next.forEach((m, i) => m && (first < 0 || m.index < next[first]!.index) && (first = i));
    if (first < 0) return;
    const m = next[first]!;
    yield m;
    const end = m.index + m[0].length;
    next.forEach((o, i) => o && o.index < end && (next[i] = matchAt(res[i], text, end)));
  }
}

const stripped = (s: string, chars: string) => {
  let [a, b] = [0, s.length];
  while (a < b && chars.includes(s[a])) a++;
  while (b > a && chars.includes(s[b - 1])) b--;
  return s.slice(a, b);
};

/** All quantities in `text`, left to right. Section numbers, citations and the like are skipped. */
export function parse(written: string, unitAt = readUnit): Quantity[] {
  // A run of digits this long is data, not a result, and the patterns would try every way to cut it.
  const shown = written.replace(/\d{40,}/g, (run) => ' '.repeat(run.length));
  // The auditor takes every dash for a sign. Its recorded answers stay as they are, and papers in the app are read with more care.
  const plain = unitAt === readUnit;
  const text = plain ? shown : settleDashes(settleCommas(shown, unitAt), unitAt);
  const blocked = [...shown.matchAll(NOT_A_QUANTITY)].map((m): [number, number] => [m.index, m.index + m[0].length]);
  const found: Quantity[] = [];
  const taken: [number, number][] = [];
  const free = (a: number, b: number, checkBlocked = true) =>
    !taken.some(([x, y]) => a < y && x < b) && !(checkBlocked && blocked.some(([x, y]) => x <= a && a < y));
  const valueAt = (m: RegExpExecArray) => m.index + (m.groups!.open?.length ?? 0);

  const add = (m: RegExpExecArray, errors: Err[], total: Dec | null = null) => {
    const g = m.groups!;
    let past = m.index + m[0].length;
    let exp = powerOf(g.x);
    const behind = plain || g.x || !errors.length ? null : matchAt(POWER_BEHIND, text, past);
    if (behind && (g.open ? !behind.groups!.close : !!behind.groups!.close && /[(\[]/.test(text[m.index - 1] ?? ''))) {
      exp = powerOf(behind.groups!.x ?? behind.groups!.sup);
      past += behind[0].length;
    }
    // In 1.52 ± 3 × 10^-2 the power belongs to the error, and in 4.52 ± 0.08 × 10^-5 to both.
    let loosePower = false;
    if (!plain && g.x && !g.open && errors.length === 1 && /±|\+\/?-/.test(m[0])) {
      const [size, alone] = [dec(g.v).abs(), errSize(errors[0]).scale(exp)];
      if (alone.cmp(size) <= 0 && alone.cmp(quantumOf(g.v).scale(-1)) >= 0) {
        if (errSize(errors[0]).cmp(size) > 0) {
          errors = errors.map((e) => ({ ...e, plus: alone, minus: alone }));
          exp = 0;
        } else loosePower = true;
      }
    }
    const word = plain ? null : (matchAt(LARGE, text, past) ?? (g.x ? null : matchAt(E_POWER, text, past)));
    if (word) {
      exp += LARGE_WORDS[word[1].toLowerCase()] ?? powerOf(word[1]);
      past += word[0].length;
    }
    // No quantity has a power this large, and lining such numbers up would take forever.
    if (Math.abs(exp) > 400) return;
    let [unit, end] = unitAt(text, past);
    const own: Err[] = [];
    const error = plain || errors.length ? null : matchAt(ERROR_BEHIND, text, end);
    if (error && (unit || (g.x && error.groups!.x)) && Math.abs(powerOf(error.groups!.x)) <= 400) {
      const [same, stop] = unitAt(text, error.index + error[0].length);
      const by = unit && same ? (compatible(unit, same) ? same.scale.div(unit.scale) : null) : Dec.one;
      if (by) {
        const size = dec(error.groups!.e).scale(powerOf(error.groups!.x)).mul(by);
        own.push({ plus: size, minus: size, label: '' });
        [unit, end] = [unit ?? same, stop];
      }
    }
    let before = text.slice(Math.max(0, m.index - 70), m.index);
    // The minus may stand before the bracket: x = -(4.75 ± 0.03).
    const dash = !plain && g.open?.startsWith('(') ? MINUS_BEFORE.exec(before) : null;
    // Behind another number it is taken from that one, or makes a range.
    const minus = dash && !endsWithNumber(before.slice(0, dash.index).trimEnd(), unitAt) ? dash : null;
    if (minus) before = before.slice(0, minus.index + minus[1].length);
    const value = dec(g.v).scale(exp);
    while (/[([ ]$/.test(before)) before = before.slice(0, -1);
    const sym = SYMBOL_BEFORE.exec(before);
    const near = before.slice(-24);
    const bnd = BOUND_BEFORE.exec(near);
    const start = valueAt(m);
    const from = minus ? m.index - minus[0].length + minus[1].length : m.index;
    found.push({
      value: minus ? value.neg() : value,
      quantum: quantumOf(g.v).scale(exp),
      errors: errors.map((e) => ({ plus: e.plus.scale(exp), minus: e.minus.scale(exp), label: e.label })).concat(own),
      total: total && total.scale(exp),
      unit,
      symbol: sym ? stripped(sym.groups!.s, '⟨|([{') : '',
      text: shown.slice(from, end).trim(),
      start: from,
      end,
      bound: !bnd ? '' : ABOVE.includes(bnd[1]) ? '>' : '<',
      approx: APPROX_BEFORE.test(near),
      ...(loosePower && { loosePower }),
    });
    taken.push([start, end]);
  };

  // Each pattern looks at every letter, and most sentences have none of these signs.
  for (const m of /[\^_]/.test(text) ? text.matchAll(ASYM) : []) {
    if (!free(m.index, m.index + m[0].length)) continue;
    const g = m.groups!;
    add(m, [{ plus: dec(g.up || g.up2), minus: dec(g.dn || g.dn2), label: '' }]);
  }
  for (const m of /±|\+\/?-/.test(text) ? both(text, PM_IN, PM) : []) {
    if (!free(valueAt(m), m.index + m[0].length)) continue;
    const g = m.groups!;
    add(
      m,
      [1, 2, 3].filter((n) => g[`e${n}`]).map((n) => ({ plus: dec(g[`e${n}`]), minus: dec(g[`e${n}`]), label: labelIn(g, n) })),
    );
  }
  for (const m of text.matchAll(PLAIN)) {
    const g = m.groups!;
    const at = m.index;
    if (!free(at, at + m[0].length, !g.e1)) continue;
    const prev = at ? text[at - 1] : ' ';
    if (/\p{L}/u.test(prev) || '_^'.includes(prev) || (prev === '.' && at > 1 && /\p{N}/u.test(text[at - 2]))) continue;
    const inLast = (s: string) => (s.includes('.') ? dec(s) : dec(s).mul(quantumOf(g.v)));
    const errors: Err[] = [];
    for (let n = 1; n < 8 && g[`e${n}`] !== undefined; n++) {
      const size = inLast(g[`e${n}`]);
      errors.push({ plus: size, minus: size, label: labelIn(g, n) });
    }
    const total = g.e1 ? g.total0 || g.total : undefined;
    add(m, errors, total ? inLast(total) : null);
  }
  const rest = { errors: [], total: null, symbol: '', bound: '' as const, approx: false };
  for (const m of /10[\^{⁻−-]/.test(text) ? text.matchAll(BARE_POW) : []) {
    const end0 = m.index + m[0].length;
    const exp = powerOf(m.groups!.x);
    if (!free(m.index, end0, false) || Math.abs(exp) > 400) continue;
    const quantum = Dec.one.scale(exp);
    const [unit, end] = unitAt(text, end0);
    found.push({ ...rest, value: m.groups!.s ? quantum.neg() : quantum, quantum, unit, text: shown.slice(m.index, end), start: m.index, end });
    taken.push([m.index, end]);
  }
  for (const m of ANY_WORD.test(text) ? text.matchAll(WORD) : []) {
    const end = m.index + m[0].length;
    if (free(m.index, end))
      found.push({ ...rest, value: Dec.of(WORDS.indexOf(m[1].toLowerCase())), quantum: Dec.one, unit: null, text: m[0], start: m.index, end });
  }
  found.sort((a, b) => a.start - b.start);
  if (!plain) sharePowers(shown, found);
  return shareUnits(shown, found, plain);
}

/** `10 – 20 × 10^3` goes from 10,000 to 20,000. */
function sharePowers(text: string, qs: Quantity[]) {
  for (let i = qs.length - 2; i >= 0; i--) {
    const [a, b] = [qs[i], qs[i + 1]];
    const power = /[×·x*]\s*10\^?\{?([-−+]?\d+|⁻?[¹²³⁴⁵⁶⁷⁸⁹⁰]+)|\d\)?[ -]?(thousand|million|billion|trillion)/i;
    if (a.unit || power.test(a.text) || !/^\s?[-−–]+\s?$/.test(text.slice(a.end, b.start))) continue;
    const said = power.exec(b.text);
    const by = said?.[2] ? LARGE_WORDS[said[2].toLowerCase()] : powerOf(said?.[1]);
    if (!by || a.value.abs().cmp(b.value.scale(-by).abs()) >= 0) continue;
    const up = (d: Dec) => d.scale(by);
    qs[i] = {
      ...a,
      value: up(a.value),
      quantum: up(a.quantum),
      errors: a.errors.map((e) => ({ ...e, plus: up(e.plus), minus: up(e.minus) })),
      total: a.total && up(a.total),
    };
  }
}

/** "10, 20 and 30 GeV" is a list. "Three 20 GeV beams" is none. */
export const inOneList = (gap: string) => /\S/.test(gap) && LIST_GAP.test(gap);
/** In `0.04, 0.06 and 0.09 fm` or `0.04–0.12 fm` the unit belongs to every number. */
function shareUnits(text: string, qs: Quantity[], plain: boolean): Quantity[] {
  for (let i = qs.length - 2; i >= 0; i--)
    if (!qs[i].unit && qs[i + 1].unit && (plain ? LIST_GAP.test(text.slice(qs[i].end, qs[i + 1].start)) : inOneList(text.slice(qs[i].end, qs[i + 1].start))))
      qs[i] = { ...qs[i], unit: qs[i + 1].unit };
  return qs;
}

// ---------------------------------------------------------------- comparison

/** From the best answer to the worst. */
export const VERDICTS = [
  'exact',
  'rounded',
  'converted',
  'combined errors',
  'part of the error left out',
  'different uncertainty',
  'different unit',
  'opposite sign',
  'different power of ten',
  'belongs to another quantity',
  'limit quoted as a value',
  'inside the error bar, but not the reported value',
  'not in the source',
] as const;
export type Verdict = (typeof VERDICTS)[number];
export const isOk = (v: Verdict) => VERDICTS.indexOf(v) < 4;
export const rankOf = (v: Verdict) => VERDICTS.indexOf(v);

export interface Match {
  claim: Quantity;
  source: Quantity | null;
  verdict: Verdict;
}

const HALF = Dec.of('0.5');
/** True if writing `src` to the claim's last digit gives `claim`. Ties may go either way. */
const roundsTo = (src: Dec, claim: Dec, quantum: Dec) => src.sub(claim).abs().lte(quantum.mul(HALF));
export const sig = (d: Dec) => d.trim().abs().n.toString();

/** Compares uncertainties after moving the source into the claim's units. Null means they agree. */
function errorsAgree(c: Quantity, s: Quantity, factor: Dec): Verdict | null {
  const half = c.quantum.mul(HALF);
  if (c.total && s.total && !c.total.sub(s.total.mul(factor)).abs().lte(half)) return 'different uncertainty';
  if (!c.errors.length) return null;
  if (!s.errors.length) return 'different uncertainty';
  const ce = c.errors;
  const se = s.errors.map((e) => ({ plus: e.plus.mul(factor), minus: e.minus.mul(factor), label: e.label }));
  const close = (a: Dec, b: Dec) => {
    // An error is written to the same decimal place as its value, or finer.
    const q = a.isZero ? c.quantum : smaller(c.quantum, Dec.one.scale(a.trim().e));
    return roundsTo(b, a, q) || a.sub(b).abs().lte(half);
  };
  if (se.length === 1 && c.total && close(c.total, errSize(se[0]))) return 'combined errors';
  if (ce.length === se.length) {
    if (!ce.every((a, i) => close(a.plus, se[i].plus) && close(a.minus, se[i].minus))) return 'different uncertainty';
    return ce.some((a, i) => a.label && se[i].label && a.label !== se[i].label) ? 'different uncertainty' : null;
  }
  if (ce.length === 1) {
    const own = errSize(ce[0]);
    if (close(own, inQuadrature(se.map(errSize))) || (s.total && close(own, s.total.mul(factor)))) return 'combined errors';
    if (se.some((e) => close(own, errSize(e))))
      return se.some((e) => ce[0].label && e.label === ce[0].label && close(own, errSize(e))) ? null : 'part of the error left out';
  }
  if (ce.length > 1 && ce.length < se.length && ce.every((a) => se.some((b) => close(errSize(a), errSize(b))))) return 'part of the error left out';
  return 'different uncertainty';
}

export const symbolKey = (s: string) => {
  const t = s.replace(/[{}\s,()[\]|⟨⟩]/g, '');
  return /^[mM]_/.test(t) ? t.replaceAll('m_', 'M_').toLowerCase() : t;
};
const cut = (s: string): [string, string] => (s.includes('_') ? [s.slice(0, s.indexOf('_')), s.slice(s.indexOf('_') + 1)] : [s, '']);

/** True when both sides name a symbol and the names cannot be the same thing. */
export function symbolsClash(a: string, b: string): boolean {
  if (!a || !b) return false;
  const [ka, kb] = [symbolKey(a), symbolKey(b)];
  if (ka.startsWith(kb) || kb.startsWith(ka)) return false;
  const [headA, subA] = cut(ka);
  const [headB, subB] = cut(kb);
  if (headA.toLowerCase() !== headB.toLowerCase()) return true;
  const parts = new Set(subA.split(/[^\p{L}\p{N}_]+/u));
  return !!subA && !!subB && !subB.split(/[^\p{L}\p{N}_]+/u).some((p) => parts.has(p));
}

/** How the claimed quantity relates to one source quantity. */
export function compare(c: Quantity, s: Quantity): Verdict {
  let factor = Dec.one;
  let converted = false;
  let unitOk = true;
  if (c.unit && s.unit) {
    if (compatible(c.unit, s.unit)) {
      if (!s.unit.scale.eq(c.unit.scale)) factor = s.unit.scale.div(c.unit.scale);
      converted = c.unit.name !== s.unit.name;
    } else unitOk = false;
  } else if (c.unit?.percent && !s.unit && !isCount(s)) [factor, converted] = [Dec.of(100), true];
  const sv = s.value.mul(factor);

  if (roundsTo(sv, c.value, c.quantum) && !(!sv.isZero && c.value.isZero)) {
    if (!unitOk) return 'different unit';
    if (symbolsClash(c.symbol, s.symbol)) return 'belongs to another quantity';
    if (s.bound && !c.bound && c.symbol && !c.approx) return 'limit quoted as a value';
    const err = errorsAgree(c, s, factor);
    if (err) return err;
    if (converted) return 'converted';
    return c.value.eq(sv) && c.quantum.lte(s.quantum) ? 'exact' : 'rounded';
  }
  if (unitOk && !sv.isZero && !c.value.isZero && roundsTo(sv.neg(), c.value, c.quantum)) return 'opposite sign';
  if (unitOk && !sv.isZero && !c.value.isZero && sig(c.value).length > 1 && sig(c.value) === sig(s.value)) return 'different power of ten';
  const total = totalError(s);
  if (unitOk && total && !total.isZero && sv.sub(c.value).abs().lte(total.mul(factor))) return 'inside the error bar, but not the reported value';
  return 'not in the source';
}

const before = (a: number[], b: number[]) => {
  const i = a.findIndex((x, k) => x !== b[k]);
  return i >= 0 && a[i] < b[i];
};

/** Checks every quantity in `claim` against the quantities in `source`. */
export function check(claim: string | Quantity[], source: string | Quantity[]): Match[] {
  const cq = typeof claim === 'string' ? parse(claim) : claim;
  const sq = typeof source === 'string' ? parse(source) : source;
  const assigned = sq.filter((s) => s.symbol && s.errors.length);
  return cq.map((c) => {
    let best: Match = { claim: c, source: null, verdict: 'not in the source' };
    let top = [99, 9, 9];
    for (const s of sq) {
      const verdict = compare(c, s);
      if (verdict === 'not in the source') continue;
      // Prefer the best verdict, then the source with the same symbol, then the one with errors.
      const rank = [rankOf(verdict), c.symbol && c.symbol === s.symbol ? 0 : 1, s.errors.length ? 0 : 1];
      if (before(rank, top)) [top, best] = [rank, { claim: c, source: s, verdict }];
    }
    if (best.source && isOk(best.verdict) && c.symbol && c.errors.length && !best.source.symbol) {
      const own = assigned.filter((s) => s.symbol === c.symbol);
      if (own.length && !own.some((s) => isOk(compare(c, s)))) best = { claim: c, source: own[0], verdict: 'belongs to another quantity' };
    }
    return best;
  });
}

// ---------------------------------------------------------------- agreement

/** How many standard deviations two results are apart, treating them as independent. Null when they can't be compared. */
export function tension(a: Quantity, b: Quantity): Dec | null {
  if (!a.errors.length || !b.errors.length || !a.unit !== !b.unit) return null;
  if (a.unit && b.unit && !compatible(a.unit, b.unit)) return null;
  const factor = a.unit && b.unit ? b.unit.scale.div(a.unit.scale) : Dec.one;
  const diff = a.value.sub(b.value.mul(factor));
  // Asymmetric errors: use the side that faces the other value.
  const up = diff.sign > 0;
  const total = inQuadrature([...a.errors.map((e) => (up ? e.minus : e.plus)), ...b.errors.map((e) => (up ? e.plus : e.minus).mul(factor))]);
  return total.isZero ? null : diff.abs().div(total);
}
