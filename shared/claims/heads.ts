/**
 * What the head of a column, the name of a row, a column "Unit" and a caption say about the numbers of a table: their
 * unit, their power of ten, and their sign. A cell alone, like 4.75(3), says none of it. What is only half understood
 * is said to be unclear, so that nobody is told that two numbers agree or differ because of it.
 */
import { lowered, type Unit } from './quantities.js';
import { looseUnit, readAnyUnit, sameUnit, wholeUnit } from './units.js';

export interface UnitSaid {
  /**
   * `sure`: a unit, and nothing else it could be. `likely`: letters that name something else now and then, like A in
   * "Sample (A)". `loose`: letters that aren't known here. `unclear`: there is a unit, and not all of it was understood.
   * `noted`: a mark leads to a note, which may hold the unit.
   */
  state: 'none' | 'sure' | 'likely' | 'loose' | 'unclear' | 'noted';
  /** How it is written behind a number. */
  text: string;
}
const NONE: UnitSaid = { state: 'none', text: '' };
const UNCLEAR: UnitSaid = { state: 'unclear', text: '' };

export interface Power {
  by: number;
  unit: Unit | null;
  /** The unit that goes with it was not understood. */
  halfRead: boolean;
  /**
   * `times`: the cells have to be multiplied with it, as under `n (10^19 cm^-3)`. `held`: they were, as under
   * `n × 10^-19`, and not everybody keeps to that. `either`: it could be both, or belong to something else.
   */
  form: 'times' | 'held' | 'either';
  caption: boolean;
}

/** Every cell of a column asks for the same head, so the last few hundred answers are kept. */
function remembered<T>(read: (text: string, where: string) => T): (text: string, where?: string) => T {
  const known = new Map<string, T>();
  return (text, where = '') => {
    // A head as long as this is a sentence, and the unit stands near its end.
    const said = text.slice(-600);
    const key = `${where}\n${said}`;
    let answer = known.get(key);
    if (answer === undefined) {
      answer = read(said, where);
      if (known.size > 500) known.clear();
      known.set(key, answer);
    }
    return answer;
  };
}

// ---------------------------------------------------------------- units
interface Bracket {
  from: number;
  to: number;
  text: string;
}
/** The outer brackets of a head, whatever is nested in them. */
function brackets(head: string): Bracket[] {
  const out: Bracket[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < head.length; i++) {
    if (head[i] === '(' || head[i] === '[') {
      if (!depth++) from = i;
    } else if ((head[i] === ')' || head[i] === ']') && depth && !--depth) out.push({ from, to: i + 1, text: head.slice(from + 1, i).trim() });
  }
  return out;
}

/** `kt`, `Mt CO2/yr` and `a.u.`, but not `ours`, `HISQ` or `stat`. */
const LIKE_UNIT =
  /^(?![kMBG]$)(?:\p{L}{1,2}|(?:\p{L}\.){2,}|(?!stat$|sys$|syst$|tot$|this|our)\p{Ll}{1,3}|\p{Ll}{1,2}\p{Lu}\p{L}{0,3}|.*(?:\/|\^|€|\$|£|°).*)$/u;
const TEN = String.raw`(?:10\^\{?[-−]?\d{1,3}\}?|10⁻?[¹²³⁴⁵⁶⁷⁸⁹⁰]+|(?<![\d\p{L}.])1[eE][-+−]?\d{1,3}(?!\d))`;
const HAS_TEN = new RegExp(TEN, 'u');

/** Words, and first letters of symbols, that go with a unit of one letter: Field (T), Bias (V), T_c (K). */
const MEASURES: Record<string, [words: string, symbols: string]> = {
  K: ['temperature|temp\\b|warming|cooling|heating|gap|shift', 'TΔδθΘ'],
  T: ['field|induction|magneti[sz]ation', 'BHμ'],
  G: ['field|induction|magneti[sz]ation', 'BH'],
  M: ['concentration|molarity|conc\\b', 'cC'],
  V: ['voltage|bias|potential|emf|swing', 'UVEΔφΦηη'],
  A: ['current', 'Ii'],
  W: ['power', 'PLQ'],
  J: ['energy|work|heat', 'EWQU'],
  N: ['force|load|weight|thrust', 'Ff'],
  s: ['time|period|duration|delay|latency|age\\b|life|runtime|interval|width|decay', 'tTτPΔ'],
  h: ['time|period|duration|delay|age\\b|life|runtime|interval|exposure', 'tTτPΔ'],
  m: ['length|height|depth|distance|width|thickness|radius|diameter|size|elevation|altitude|range|level|position|spacing|wave', 'LlhHdDzxyrRwλΔσ'],
  g: ['mass|weight|amount|yield|dose|load', 'mMwW'],
};
const MEASURE = Object.fromEntries(
  Object.entries(MEASURES).map(([unit, [words, symbols]]) => [
    unit,
    [new RegExp(`\\b(?:\\w*(?:${words}))`, 'i'), new RegExp(`^\\W*[${symbols}](?!\\p{Ll}{2})`, 'u')] as const,
  ]),
);
/** Whether a head is about something that is measured in this unit. */
const fits = (unit: string, head: string) => !!MEASURE[unit]?.some((re) => re.test(head));
const time = (u: Unit) => u.kind === 'T1';
const one = (s: string) => (/^\p{L}$/u.test(s) ? s : '');

/** Params (M) are millions, but B (G) is in gauss. */
const MAGNITUDE = /^[kMBG]$/;
/** Reads what stands in a bracket or a cell and is nothing but a unit. */
function alone(text: string): UnitSaid {
  const said = text.replace(/^(?:in |units? (?:of )?|units?: )/i, '').trim();
  if (!said || HAS_TEN.test(said)) return NONE;
  if (wholeUnit(said)) return { state: 'sure', text: said.replace(/^1[ ]?(?=\/)/, '') };
  if (LIKE_UNIT.test(said) && looseUnit(` ${said}`, 0)?.end === said.length + 1) return { state: 'loose', text: said };
  return halfRead(said) ? UNCLEAR : NONE;
}
/** It starts with a unit and goes on with something that isn't understood. */
const halfRead = (text: string) => {
  const said = text.replace(/^1[ ]?(?=\/)/, '');
  const [unit, end] = readAnyUnit(` ${said}`, 0);
  return !!unit && (!!unit.rest || (end <= said.length && /^[ ]?[/·*⋅√^(]/.test(said.slice(end - 1))));
};

/** `E / GPa` is a modulus in gigapascals, `Images/s` a rate, and `Cost/kg` may be either. */
function behindSlash(head: string, row: boolean): UnitSaid {
  const cut = /\s?\/\s?(?!$)/g;
  // κ W/(m K)
  for (const m of head.matchAll(/ (?=\S)/g)) {
    const [left, tail] = [head.slice(0, m.index), head.slice(m.index + 1)];
    if (!row && !/[/([]/.test(left) && !HAS_TEN.test(left) && !/^[/·⋅*×(=]/.test(tail) && /[/^√]/.test(tail) && wholeUnit(tail))
      return { state: 'sure', text: tail };
  }
  // Images/s, km/s, mg/L
  const whole = wholeUnit(head);
  for (let m; (m = cut.exec(head));) {
    const [left, right] = [head.slice(0, m.index).trim(), head.slice(m.index + m[0].length).trim()];
    if (!left || HAS_TEN.test(right) || /[()[\]]/.test(left)) continue;
    // Fe/Co
    if (/^\p{Lu}\p{Ll}?\d?$/u.test(left) && /^\p{Lu}\p{Ll}$/u.test(right) && !wholeUnit(right)) return NONE;
    const unit = wholeUnit(right);
    if (!unit) {
      if (halfRead(right) && !row) return UNCLEAR;
      const loose = !row && !/\s/.test(right) && /^\p{Ll}{0,2}\p{Lu}\p{L}{0,3}$|^\p{Ll}{2}$/u.test(right) ? looseUnit(` ${right}`, 0) : null;
      if (loose?.end === right.length + 1) return UNCLEAR;
      continue;
    }
    if (row && (right.length < 2 || left.length < 3)) return NONE;
    const word = /(\p{L}+)$/u.exec(left)?.[1] ?? '';
    const symbol = left.length < 4 || /[_^\u0370-\u03ff]/.test(left);
    if (one(right))
      return fits(right, left) && (symbol || right !== 's' || !/s$/.test(word))
        ? { state: 'sure', text: right }
        : whole && /\p{Ll}{2,}s$/u.test(left) && time(unit)
          ? { state: 'sure', text: left + '/' + right }
          : UNCLEAR;
    if (symbol) return { state: 'sure', text: right };
    // Epochs/hour and words/min count, Time/ms doesn't.
    if (time(unit)) {
      if (fits('s', left)) return { state: 'sure', text: right };
      return whole && /\p{Ll}{2,}s$/u.test(left) ? { state: 'sure', text: `${left}/${right}` } : UNCLEAR;
    }
    // Loss/cm and Cost/kg are no lengths and masses.
    const size = unit.massDim < 0 || /^(?:L[23]?1?|L3|M1)$/.test(unit.kind ?? '');
    if (size && !fits('m', left) && !/mass|weight|amount|volume|area|surface|dose/i.test(left)) return UNCLEAR;
    return { state: 'sure', text: right };
  }
  return whole && /[/^]/.test(head) ? { state: 'sure', text: head } : NONE;
}

/** The unit that a head names, as in `m_π [MeV]`. */
const readUnitIn = (head: string, row: boolean): UnitSaid => {
  // In W/(m K) the bracket belongs to the unit, and in "Parameter(s)" to the word.
  const all = brackets(head).filter(
    (b) =>
      b.text &&
      !/[/·⋅*√]\s?$/u.test(head.slice(0, b.from)) &&
      !(/^e?s$/.test(b.text) && /\p{L}$/u.test(head.slice(0, b.from))) &&
      !/^\^\{?[-−]/.test(head.slice(b.to)),
  );
  const said = all.map((b) => (MAGNITUDE.test(b.text) && !fits(b.text, head) ? NONE : alone(b.text)));
  // The power of ten has a unit behind it, and that one is read with the power.
  const sure = said.filter((s) => s.state === 'sure');
  if (sure.length) {
    const [first] = sure.map((s) => wholeUnit(s.text)!);
    if (sure.some((s) => !sameUnit(first, wholeUnit(s.text)!))) return UNCLEAR;
    const letter = one(sure[0].text);
    // Sample (A), Model (T)
    if (letter && !fits(letter, head) && !/[_^=\u0370-\u03ff]/.test(head)) return { ...sure[0], state: 'likely' };
    return sure[0];
  }
  if (said.some((s) => s.state === 'unclear')) return UNCLEAR;
  if (all.some((b) => HAS_TEN.test(b.text))) return NONE;
  const loose = said.findLast((s) => s.state === 'loose');
  if (loose) return loose;
  const tail = /(?:\bin |, )([^,]{1,40})$/.exec(head)?.[1];
  if (tail && (!row || head.includes(','))) {
    const unit = wholeUnit(tail);
    if (unit && !(one(tail) && !fits(tail, head))) return { state: 'sure', text: tail };
    if (!unit && !row) {
      const s = alone(tail);
      if (s.state === 'unclear' || (s.state === 'loose' && !/^\p{Ll}{3}$/u.test(tail))) return s;
    }
  }
  // "Gap meV" and Gap_{meV}
  const last = row ? null : /(?:^|[ :–—]|_\{?)([^ :–—_{}]{2,12})\}?$/u.exec(head);
  if (last && last.index > 0 && !/^\p{Ll}{3,}$/u.test(last[1]) && !/[/()]/.test(head) && !HAS_TEN.test(head) && wholeUnit(last[1]))
    return { state: 'likely', text: last[1] };
  return behindSlash(
    head
      .replace(/(?<![/·⋅*√]\s?)[([][^()[\]]*[)\]]\s*$/, '')
      .replace(/\/\s?\(([^()]*)\)$/, (all, unit) => (/\s|·/.test(unit) ? all : `/${unit}`))
      .trim(),
    row,
  );
};
export const unitIn = remembered((head, row) => readUnitIn(head, row === 'row'));

const NOTED = /(?<=[\p{L}\p{N})\]}])\s?(?:\^\{?(?:[a-h]|\*{1,3}|[†‡§¶])\}?|[*†‡§¶])$/u;
/** Together: the head of the column, the name of the row, and the cell under "Unit". */
export function unitFor(column: string, row: string, beside: string): UnitSaid {
  const all = [unitIn(column), unitIn(row, 'row'), alone(beside)].filter((s) => s.state !== 'none');
  const [first, ...more] = all;
  // The unit may stand in the note that a mark leads to.
  if (!first) return NOTED.test(column) || NOTED.test(row) ? { state: 'noted', text: '' } : NONE;
  // A row "Strength (MPa)" under a column "Value (GPa)".
  for (const s of more) {
    if (s.state === 'unclear' || first.state === 'unclear') return UNCLEAR;
    const [a, b] = [first, s].map((x) => wholeUnit(x.text));
    if (a && b ? !sameUnit(a, b) : first.text !== s.text) return UNCLEAR;
  }
  return first;
}

// ---------------------------------------------------------------- powers of ten
const FACTOR =
  /(?:10\^\{?([-−]?\d{1,3})\}?|10(⁻?[¹²³⁴⁵⁶⁷⁸⁹⁰]+)|(?<![\d\p{L}.])1[eE]([-+−]?\d{1,3})(?!\d))|\b(thousand|million|billion|trillion)s?\b|(?<=[([])(?:in )?([kKMBG])(?=[)\]])/giu;
const LARGE: Record<string, number> = { thousand: 3, k: 3, K: 3, million: 6, M: 6, billion: 9, B: 9, G: 9, trillion: 12 };
const signed = (s: string) => Number(s.replace('−', '-'));

/** What a head, the name of a row or a caption says about the size of the numbers. */
const readPowersIn = (head: string, caption: boolean, row: boolean): Power[] => {
  const inside = brackets(head);
  return [...head.matchAll(FACTOR)].flatMap((m): Power[] => {
    if (m[5] && (!(m[5] in LARGE) || fits(m[5], head))) return [];
    const by = m[4] ? LARGE[m[4].toLowerCase()] : m[5] ? LARGE[m[5]] : m[1] ? signed(m[1]) : m[2] ? Number(lowered(m[2])) : signed(m[3]);
    const end = m.index + m[0].length;
    const bracket = inside.find((b) => b.from < m.index && end <= b.to);
    const before = head.slice(bracket ? bracket.from + 1 : 0, m.index);
    // 10^3 1/s
    const after = head.slice(end, bracket ? bracket.to - 1 : undefined).replace(/^(\s?)1(?=\/)/, '$1');
    const start = before.trim().replace(/^(?:in\b|units?\b(?: of\b)?)\s*/i, '');
    const [unit, past] = after.trim() ? readAnyUnit(after.startsWith(' ') ? after : ` ${after}`, 0) : [null, 0];
    const loose = unit ? null : after.trim() ? looseUnit(after.startsWith(' ') ? after : ` ${after}`, 0) : null;
    const length = after.length + (after.startsWith(' ') ? 0 : 1);
    const read = !after.trim() || (!!unit && !unit.rest && past === length) || loose?.end === length;
    let form: Power['form'] = 'either';
    if (caption)
      form = /(?:units? of|multipl(?:ied|y) (?:by|with)|given (?:in|as)|(?:are|is|values?|numbers?) in|scaled by|factors? of)\s*[×·]?\s*$/i.test(before)
        ? 'times'
        : 'either';
    else if (bracket) form = /^[×·*x$€£]?$/.test(start) || /^[×·*x]?\s*[$€£]$/.test(start) ? 'times' : /[×·*x]\s*$/.test(start) ? 'held' : 'either';
    else if (/(?:\/\s?|\bin |, )(?:[×·]\s?)?$/.test(before)) form = 'times';
    else if (m[4]) form = 'times';
    // 10^{3} χ (emu/mol), and n × 10^{-19} (cm^-3)
    else if (!start && /^\s?[×·]?\s?[^\s([]/.test(after) && !unit && !/^\s?\/|^\s?\p{L}+\^/u.test(after)) form = 'held';
    // n × 10^{-19} cm^-3 without a bracket may be meant either way.
    else if (/[^)\]\s]\s?[×·*x]\s?$/.test(before) && !unit) form = 'held';
    // A row that is called "10^18 cm^-3" is one of several samples.
    if (row && form === 'either' && !bracket && !/[)\]]\s?[×·*x]?\s?$/.test(before)) return [];
    // What stands in a bracket of its own behind it was read as the unit of the head.
    const mine = form === 'times' || (form === 'either' && !!bracket);
    const name = m[5] ? wholeUnit(head.slice(0, m.index - 1).trim()) : /^[$€£]/.test(start) ? wholeUnit(start[0]) : null;
    return [{ by, unit: name ?? (mine || caption ? (unit ?? loose?.unit ?? null) : null), halfRead: mine && !caption && !read, form, caption }];
  });
};
export const powersIn = remembered((head, where) => readPowersIn(head, where === 'caption', where === 'row'));

/** A cell in a second line of heads that only holds a unit: `(10^19 cm^-3)`, `(K)`. */
export function saysUnit(cell: string): boolean {
  const said = cell.replace(/^[([]([^]*)[)\]]$/, '$1').trim();
  const ten = new RegExp(`^[×·]?\\s*${TEN}`, 'u').exec(said);
  if (!ten) return !!wholeUnit(said);
  return ten[0].length === said.length || !!wholeUnit(said.slice(ten[0].length));
}

// ---------------------------------------------------------------- a cell in the line of its row
export interface Around {
  unit: UnitSaid;
  /** Of the head, the name of the row and the column "Unit". Only without any of them, those of the caption. */
  powers: Power[];
  /** Units that only the caption names: "Moduli in MPa." */
  caption: Unit[];
  /** The head says that the cells have another sign, or none: `-ΔH`, `|V|`. */
  sign: boolean;
  /** Words of the head and the row. */
  names: string;
}
const TURNED = /\||[([]\s?[-−–]|(?:^|[\s(=;:,])[-−–]\s?[\p{L}Δ⟨∣]|\b(?:abs|absolute|magnitude|modulus|negative|minus)\b/iu;
const CAPTION_UNIT = /(?:\b(?:in units? of|units? of|unit is|in) |, )([^\s,;]{1,24}(?: [^\s,;]{1,6}\^\S{1,6}){0,3}?)(?=[.,;)]?(?:\s|$))/g;

export const numeric = (cell: string) => /^[-−–+(~≈<>]*\s*\d/.test(cell) && !/[A-Za-z]{4,}/.test(cell);
/** What the cells before a number call its row: "Nonlinear index" and "n_2 (10^-19 m^2/W)". */
export const nameOf = (cells: string[]) =>
  cells
    .filter((c) => c && !numeric(c))
    .slice(0, 4)
    .join(' ');
/** The head of a column that holds the units of its rows. */
export const UNIT_HEAD = /^[([]?(?:units?|dimensions?|dim)\.?[)\]]?$/i;
/** A cell behind a number, in a column without a head, that is nothing but a unit. */
export const besideUnit = (cell: string) => (!cell.includes(': ') && !/^\d/.test(cell) && wholeUnit(cell) ? cell : '');

const captionUnits = remembered((caption): Unit[] =>
  [...[...caption.matchAll(CAPTION_UNIT)].map((m) => m[1].replace(/[.)]+$/, '')), ...brackets(caption).map((b) => b.text)]
    .filter((u) => u.length > 1 || u === '%')
    .flatMap((u) => wholeUnit(u) ?? []),
);

/** What stands around the number at `start` in a row like "Caption. Sample A; E (GPa): 4.52(8); Other: 1.7." */
export function around(text: string, lead: number, start: number): Around {
  const column = text.slice(Math.max(lead, text.lastIndexOf('; ', start - 1) + 1), start).trim();
  const cells = text.slice(lead).replace(/\.$/, '').split('; ');
  const index = text.slice(lead, start).split('; ').length - 1;
  const named = cells.map((c) => /^([^:]*): (.*)$/.exec(c)).find((m) => m && UNIT_HEAD.test(m[1]));
  const beside = named?.[2] ?? besideUnit(cells[index + 1] ?? '');
  const name = nameOf(cells.slice(0, Math.min(index, 6)).map((c) => (UNIT_HEAD.test(/^([^:]*): /.exec(c)?.[1] ?? '') ? '' : c.replace(/^[^:]*: /, ''))));
  const caption = text.slice(0, lead);
  const head = column.replace(/:[^:]*$/, '');
  let powers = [powersIn(head), powersIn(name, 'row'), powersIn(`(${beside})`)].flat();
  if (!powers.length) powers = powersIn(caption, 'caption');
  return {
    unit: unitFor(head, name, beside),
    powers,
    caption: captionUnits(caption),
    // A column of its own may hold the signs.
    sign: TURNED.test(head) || TURNED.test(name) || cells.some((c) => /(?:^|: )[-−–]$/.test(c)),
    names: `${head} ${name}`,
  };
}
