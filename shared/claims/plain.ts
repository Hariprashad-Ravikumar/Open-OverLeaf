/**
 * The plain ways to write a result, and nothing else. Claims says "agrees", "another error", "another unit" or "the
 * opposite sign" only when both numbers stand in one of them. The rest of the auditor reads LaTeX as far as it can and
 * finds the places to compare. It guesses, and it is wrong now and then, so what it finds in any other way of writing
 * is shown in the author's own words, as worth a look.
 *
 * Every list here says what is known to be harmless. A word, a sign or a command that isn't on it makes the place not
 * plain. So a way to write numbers that nobody thought of costs a look, and never a wrong sentence.
 *
 * 1. In a sentence: `the gap is 1.24(3) eV`, `E_g = 1.24 ± 0.03 eV`, `a gap of (1.24 ± 0.03) × 10^-3 eV`. A harmless word
 *    or `name =` stands before the number, its unit is written right behind it, and a harmless word or the end of the
 *    phrase follows. No word that scales or denies the number is near it.
 * 2. A limit: `x < 4.5 eV`, `the error is below 4.5%`, `is at least 4.5 kV`, in a sentence that denies nothing.
 * 3. A cell of a simple table: one row of heads, all different, nothing across several columns or rows, only numbers
 *    under the heads. The head is a name, or a name with `(unit)`, `(10^3 unit)` or `(10^3)`. The same may stand in the
 *    name of the row, or in one column "Unit", but only in one of these places.
 */
import { Dec } from './decimal.js';
import { compare, compatible, isOk, type Quantity, type Unit } from './quantities.js';
import { isCounted, maybeSame, wholeUnit } from './units.js';

/** A cell of a table that is written in the third way, and where its number stands in the text of its row. */
export interface PlainCell {
  from: number;
  to: number;
  /** The head and the name of the row. */
  names: string;
  unit: string;
  ten: number;
}

/** A number with all that is known about how it is written. */
export interface Plain {
  q: Quantity;
  limit: '' | '<' | '>';
  /** The number and its unit as they are written. */
  written: string;
  unit: string;
  /** The same with the name before it, `m_s/m_u = 27.4(3)`. When all of that is the same letter for letter, both say the same, whatever it means. */
  named: string;
  /** What the sentence says beside the number, word by word, without the words that say nothing. */
  about: string[];
  /** The number is only sure to be the same as one that is written with the same letters. */
  onlySame: boolean;
  /** Something else there may say a sign. */
  signs: boolean;
  /** It says by how much something changes, and not what it is. */
  by: boolean;
  /** Which way the words of the sentence say that something goes: 1 up, -1 down, 0 when they say neither or both. */
  way: number;
}

const UP =
  /(?<!\p{L})(?:increas\p{L}*|rose|ris(?:e|es|en|ing)|gain\p{L}*|rais(?:e|es|ed|ing)|higher|faster|larger|greater|grew|grows?|improv\p{L}*)(?!\p{L})/iu;
const DOWN =
  /(?<!\p{L})(?:decreas\p{L}*|fell|falls?|fallen|drop\p{L}*|loss(?:es)?|lose[sd]?|lost|lower\p{L}*|slower|smaller|reduc\p{L}*|shr[au]nk\p{L}*|declin\p{L}*|worsen\p{L}*)(?!\p{L})/iu;
const wayOf = (text: string) => (UP.test(text) ? 1 : 0) - (DOWN.test(text) ? 1 : 0);

const list = (s: string) => new Set(s.split(' '));

// ---------------------------------------------------------------- numbers and units
const NUM = String.raw`\d+(?:\.\d+)?`;
/** `^{-3}` or `^-3` */
const RAISED = (n: string) => String.raw`\^(?:\{${n}\}|${n})`;
const TEN = String.raw`(?: ?[×·] ?10${RAISED(String.raw`[-−]?\d{1,3}`)}(?![\d.]))`;
/** stat, sys, or another short name of an error. */
const LABEL = String.raw`(?:[_^](?:\{[\p{L} .,]{1,16}\}|\p{L}{1,10}))?`;
const BRACKETS = String.raw`(?:\(\d+(?:\.\d+)?\)${LABEL})`;
const PM = String.raw`(?: ?± ?${NUM}${LABEL})`;
/**
 * `1.24`, `-1.24(3)`, `1.24(3)_stat(4)_sys × 10^-5`, `1.24 ± 0.03`, `(1.24 ± 0.03) × 10^-5`, `1.24^{+0.03}_{-0.04}`.
 * In `1.24 ± 0.03 × 10^-5` the power may belong to the error alone, so that is none.
 */
const NUMBER = new RegExp(
  String.raw`^(?:[-−]?${NUM}${PM}{1,3}(?![\d.(]| ?[×·])|\([-−]?${NUM}${PM}{1,3}\)${TEN}?|[-−]?${NUM}\^\{\+${NUM}\}_\{[-−]${NUM}\}|[-−]?${NUM}(?:\[\d+\]_tot(?=\())?${BRACKETS}{0,7}${TEN}?)`,
  'u',
);

/** The units that are read for sure. With a power and a prefix where people use one. */
const NAMES = [
  'k?eV|[MGTm]eV|µeV|μeV',
  '[kcmnpf]?m|[µμ]m|Å|k?pc|[MG]pc|au',
  '[mnpf]?s|[µμ]s|min|h|hours?|d|days?|weeks?|yr|years?|[MG]yr',
  '[km]?g|[µμ]g|ng|t|M_⊙|Da|kDa|ha',
  'm?K|°C|m?mol|[µμ]mol|nmol|kmol',
  '[mk]?V|[µμ]V|MV|m?A|[µμ]A|[nkp]A|[mkMGn]?W|[µμ]W|[mkM]?J|[kM]?N|mN',
  '[kMG]?Pa|m?bar|kbar|hPa|mmHg|atm',
  '[kMGT]?Hz|m?T|[mk]?Ω|MΩ|[dmk]?S|m?F|[µμn]F|C|mC|mAh|k?Wh',
  '[md]?L|[µμ]L|k?cal|[fpnm]b|m?Jy|[µμ]Jy|dB|m?rad|arcsec|arcmin|mas',
].join('|');
const FACTOR = String.raw`(?:${NAMES})(?:${RAISED(String.raw`[-−]?\d(?:\/2)?`)})?`;
const PRODUCT = String.raw`${FACTOR}(?:(?: ?· ?| )${FACTOR}){0,4}`;
/** Behind a slash stands one unit, or a bracket. In `mg/L·h` nobody knows where the hour belongs. */
const UNIT = new RegExp(String.raw`^(?:%|°|(?:${PRODUCT}|1)\/(?:${FACTOR}(?:\/${FACTOR})?|\(${PRODUCT}\))|${PRODUCT})$`, 'u');
/** `ms^-1` is mostly a speed whose space got lost. */
const LOST_SPACE = /(?:^|[ ·/(])[a-zµμ]{2,3}\^\{?[-−]1\}?$/u;

const units = new Map<string, Unit | null>();
/** A unit that is read for sure, or null. Something without a dimension, like mm/m and g/kg, has too many names. */
export function plainUnit(text: string): Unit | null {
  const said = text.replace(/\u00a0/g, ' ').trim();
  let unit = units.get(said);
  if (unit !== undefined) return unit;
  unit = UNIT.test(said) && !/^m?s\^|^1$/.test(said) ? wholeUnit(said) : null;
  if (unit && (unit.rest || unit.also || isCounted(unit) || (LOST_SPACE.test(said) && !/[ ·/]/.test(said)))) unit = null;
  if (unit && !unit.percent && !unit.kind && !unit.massDim) unit = null;
  if (/^s\^\{?[-−]1\}?$/.test(said)) unit = wholeUnit(said);
  if (units.size > 2000) units.clear();
  units.set(said, unit);
  return unit;
}

// ---------------------------------------------------------------- words
/** Right before a number these leave it what it is. */
const LEADS = list(
  'CI is are was were be been of at to by from and or with as in for a an the our this between until about approximately around roughly gives give gave giving yields yield yielded ' +
    'finds find found obtain obtains obtained get gets got reach reaches reached reaching has have had measure measures measured equals equal becomes became costs cost weighs takes took ' +
    'needs need uses use used contains contained holds held keeps kept covers covered achieves achieved averages averaged averaging totals delivers delivered shows showed transmits transmit ' +
    'reads read loses lost gains gained lasts lasted runs ran report reports reported determine determined estimate estimated remains remained stays stayed raises raised',
);
/** Right behind a number and its unit these go on with the sentence. */
const FOLLOWS = list(
  'and or at in for from with to of on by as is are was were after when where which while than during against between over across through if but because so wide thick long deep high tall ' +
    'gives gave fits fit explains leads led shows showed transmit transmits shifts agrees left film films layer layers beam beams pulses catchment ' +
    'we has have had it via using ' +
    'within among along around until since near then thus also only here there respectively',
);
const REL = '[=≈≃~<>≤≥≲≳]';
/** `g_A`, `E_{gap}`, `ΔV`, `T'`, `g_A^{u-d}`. A digit above may be a power. */
const NAME = String.raw`[\p{L}ℓ]{1,4}['′]?(?:[_^](?:\{[\p{L}\p{N}, ⊙⊥∥+-]{1,16}\}|\p{L}{1,12}|[⊙⊥∥])|_\p{N}+){0,3}`;
const NAMED = new RegExp(String.raw`(?:^|[\s(])(${NAME}|\p{L}{5,20}) ?(${REL})$`, 'u');
/** What stands before a name and belongs to it: `2 E`, `- V`, `a b`. */
const NOT_ALONE = /[-−–+*/×·|^_=<>≤≥≈≃~√∂⟨(\d)}\]′'%]$|(?:^|\s)(?:d|Δ|δ|∂|[b-zA-Z\u0370-\u03ff])$/u;

/** Somewhere in a sentence, or in the caption of a table: the numbers may be given in another size. */
const SCALES =
  /(?<!\p{L})(?:twice|thrice|doubles|triples|half(?!-li)|halves|thirds|quarters?|fifths|tenths|doubled?|tripled?|dozens?|tens|hundreds?|thousands?|[mb]illions?|trillions?|units?|multipl\p{L}*|divided|scaled|rescaled|normali[sz]ed|log|ln|lg|logarithms?|logarithmic|inverse|reciprocal|squared|cubed|root|powers? of)(?!\p{L})|[√‰‱]|\blog_|10\^\{?\d{0,3}\}? ?(?:times|of)/iu;
/** The same in the part of the sentence that the number stands in. */
const SCALES_NEAR = /(?<!\p{L})(?:times|factors? of|multiples?|fold|percentile|minus|plus)(?!\p{L})/iu;
/** `a third of 4.5`, `30% of 4.5`. */
const PART_OF =
  /(?:%|\d|(?<!\p{L})(?:third|quarter|fifth|sixth|seventh|eighth|ninth|tenth|percent|cent|part|fraction|share|most|some|square|cube|excess|difference|end|side)) of$/iu;
/** "far from 4.5", "compared to 4.5": the number is said about something else. */
const ELSEWHERE =
  /(?<!\p{L})(?:differ\p{L}*|far|away|apart|deviat\p{L}*|distan\p{L}*|off|compar\p{L}*|relative|contra\p{L}*|oppos\p{L}*|close|next|due|prior) (?:from|to|with)$/iu;
const DENIES =
  /(?<!\p{L})(?:not|never|no|none|nor|neither|cannot|can't|without|unlike|instead|rather|except|unless|exclu\p{L}*|rul(?:e|es|ed|ing) out|reject\p{L}*|discard\p{L}*|forbid\p{L}*|remov\p{L}*|fail\p{L}*|miss\p{L}*|lack\p{L}*|wrong\p{L}*|outside|limits?|bounds?|cut\p{L}*|only if|allow\p{L}*)(?!\p{L})|n['’]t(?!\p{L})/iu;
/** Something in the sentence that may say a sign, or turn a difference round. */
const SAYS_SIGN =
  /(?<!\p{L})(?:between|minus|plus|negative|positive|absolute|magnitude|modulus|sign|signs|opposite|relative|versus|vs|from|to|than|over|under|below|above|down|up|lower|higher|less|more|toward|towards|difference|convention|defined?|where)(?!\p{L})/iu;
/** The error may be another kind of error than the one that it is compared with. */
const KIND_OF_ERROR =
  /σ|(?<!\p{L})(?:CL|CI|SD|SE|SEM|RMS|IQR|sigma|confidence|credible|standard|deviation|statistical|systematic|errors?|uncertaint\p{L}*|intervals?)(?!\p{L})/u;

/** Words that say nothing about what a number is. All others may set two results apart. */
const SAYS_NOTHING = list(
  'a an the is are was were be been of in on at to by from with and for as we our us i it its this that these here also so thus hence therefore then now ' +
    'find finds found fit fits gives give gave given yields yield yielded get gets got obtain obtains obtained value values result results report reports show shows have has had equals equal ' +
    'which finally again clearly paper work study see seen observe observed',
);
const TOKEN = new RegExp(String.raw`${NUM}(?:\(\d[\d.]*\))*|(?:${NAME}|\p{L})(?![\p{L}\p{N}])|\p{L}[\p{L}\p{N}]*`, 'gu');
/** What a text says, word by word, without the words that say nothing. */
const said = (text: string) =>
  [...text.matchAll(TOKEN)].flatMap(([t]) => {
    const word = /^\p{L}+$/u.test(t) && t.length > 1 && t.slice(1) === t.slice(1).toLowerCase() ? t.toLowerCase() : t;
    return SAYS_NOTHING.has(word) || /^(?:A|I)$/.test(t) ? (t === 'A' ? ['A'] : []) : word.length > 3 ? word.replace(/s$/, '') : word;
  });

// ---------------------------------------------------------------- a sentence
const END = /[.?!;](?:\s+(?=[\p{Lu}(\\[])|$)/gu;
const SHORT_FORM = /(?:^|[^\p{L}])(?:Refs?|Eqs?|Figs?|Tabs?|Secs?|al|vs|cf|ca|approx|e\.g|i\.e|resp|(?<![\d)%°}] ?)[A-Z])\.$/u;
/** The sentence around a place, in a text that may have several. */
export function sentenceAround(text: string, start: number, end: number): [number, number] {
  let from = 0;
  for (const m of text.slice(0, start).matchAll(END)) if (!SHORT_FORM.test(text.slice(0, m.index + 1).slice(-12))) from = m.index + m[0].length;
  for (const m of text.slice(end).matchAll(END)) if (!SHORT_FORM.test(text.slice(0, end + m.index + 1).slice(-12))) return [from, end + m.index + 1];
  return [from, text.length];
}
/** Another sentence nearby that turns to something else: "We then grew sample B. The gap is ...". */
const TURNS =
  /(?<!\p{L})(?:second|third|other|others|another|next|then|instead|previous\p{L}*|earlier|literature|contrast|comparison|control|reference|undoped|new|old|now|also|respectively|former|latter|et al|theory|reported|expected|predicted)(?!\p{L})|(?<!\p{L})(?:samples?|films?|devices?|methods?|models?|runs?|sets?|groups?|phases?|series|batch|cases?|sites?|stars?|cells?|types?|class|part|step|stage|week|day|year) (?:\p{Lu}|\d)/iu;
export const turnsElsewhere = (before: string) => TURNS.test(before);

const LIMIT_WORDS: [RegExp, '<' | '>'][] = [
  [/(?:^|\s)(?:is|are|was|were|stays|stayed|remains|remained) (?:below|less than|at most)$/, '<'],
  [/(?:^|\s)(?:is|are|was|were|stays|stayed|remains|remained) (?:above|more than|at least)$/, '>'],
];
/** A bracket behind a number that says how sure it is, or where to look: "(95% CI 6.9 to 10.5)", "(Table 2)". */
const NEXT_IN_LIST = new RegExp(String.raw`^(?:, ${NUMBER.source.slice(1)}){0,6},? (?:to|and|or) (?=[-−\d(])${NUMBER.source.slice(1)} ?`, 'u');
const UNIT_BEHIND = new RegExp(String.raw`^(?:%|°(?!C)|${PRODUCT}(?:\/(?:${FACTOR}(?:\/${FACTOR})?|\(${PRODUCT}\)))?)(?=$|[\s.,;:)])`, 'u');
/** The unit at the start of a text, cut where the words go on. */
const unitBehind = (text: string) => UNIT_BEHIND.exec(text)?.[0] ?? '';
/** The end of the last number before a place, with its unit, and what leads to that number. */
function lastNumber(part: string): [end: number, lead: string] | null {
  const m = [...part.matchAll(new RegExp(String.raw`(?<![\p{L}\d._^{])${NUMBER.source.slice(1)}`, 'gu'))].at(-1);
  if (!m) return null;
  let end = m.index + m[0].length;
  for (let k = 0; k < 6; k++) {
    const next = /^ ?(?![-−–|(])(%|°C?|[^\s,;:()]+(?:\([^()\s]+(?: [^()\s]+)?\))?)/u.exec(part.slice(end));
    if (!next || !(/[\^/%°]/.test(next[1]) || new RegExp(`^${FACTOR}$`, 'u').test(next[1]))) break;
    end += next[0].length;
  }
  return [end, part.slice(0, m.index).trimEnd()];
}
/** "its conductivity 11.6(3) W/(m K)": the name itself stands before the number. */
const NAME_FIRST = /(?:^|\s)(?:the|its|their|our|an?)(?: \p{Ll}{3,20}){0,3} \p{Ll}{4,20}$/u;
const NO_NAME =
  /(?:^|\s)(?:below|above|under|over|beyond|within|past|exceed\p{L}*|nearly|almost|only|minus|plus|times|extra|another|additional|further|other|remaining|than|mere|least|most|next|last|first|second|third|negative|positive|absolute|approximate|equivalent|lower|upper|less|more)$/u;
const ANOTHER_RESULT = new RegExp(String.raw`^,? and an? [\p{Ll} -]{3,40} of ${NUMBER.source.slice(1)}(?: ?(?:%|°|${PRODUCT}(?:\/${FACTOR})?))?\.?$`, 'u');
/** Before a number in passing: "at 5 K", "from 1.9". */
const IN_PASSING = /(?:^|\s)(?:at|of|to|from|by|for|with|in|and|after|or|over|between|above|below|near|until)$|[=≈~<>]$|\($/u;
const HARMLESS_BRACKET =
  /^ \((?:(?:\d\d(?:\.\d)?% )?(?:CI|SD|SE|SEM|IQR)[ ,:]|see |(?:Tables?|Tabs?\.|Figs?\.|Figures?|Secs?\.|Sections?|Refs?\.|Eqs?\.) ?[…\d])[^()]{0,60}\)(?=[\s.,;:]|$)/u;

/** What stands before a number and gives it a name, whatever is in it: `m_s/m_u = `, `m(2 GeV) = `. */
const ANY_NAME = new RegExp(String.raw`(?:^|\s)((?:[^\s,;:()]*\([^()]*\)|[^\s,;:()]+)[^\s,;:()]*) ?(${REL})$`, 'u');
function nameOf(lead: string): string {
  const m = ANY_NAME.exec(lead);
  const ahead = m ? lead.slice(0, m.index).trimEnd() : '';
  return !m || (/[-−–+*/×·|^=<>≤≥≈≃~√(\d]$/.test(ahead) && !/[,;:]$/.test(ahead)) ? '' : `${m[1]} ${m[2]} `;
}

/** Behind a number and its unit: the end, a sign, or a word that is known to leave it what it is. */
function goesOn(after: string): boolean {
  const next = /^(?:\)?[.,;:]?$|\)?[,;:] | = [-−(]?\d|\)? (\p{L}+)(?![\p{L}\p{N}_^=/(-]))/u.exec(after);
  return !!next && (!next[1] || FOLLOWS.has(next[1]));
}

/** Letter for letter, but for the braces around a power and the sign that a minus is typed with. */
const letters = (s: string) =>
  s
    .replace(/\s+/g, ' ')
    .replace(/[−–]/g, '-')
    .replace(/([_^])\{([-+]?[\p{L}\p{N}]+)\}/gu, '$1$2')
    .trim();

/** Reads a number in a sentence, or says null when it isn't written in the first or the second way. */
export function plainText(text: string, q: Quantity, looseEnd: number | null): Plain | null {
  const plain = readPlain(text, q, looseEnd);
  if (plain) return plain;
  // Not plain, but the same as something that is written with the same letters.
  const [from, to] = sentenceAround(text, q.start, q.end);
  const lead = text.slice(from, q.start).trimEnd();
  const end = looseEnd ?? q.end;
  const name = nameOf(lead);
  const all = `${lead} # ${text.slice(end, to)}`;
  if (!name || SCALES.test(all) || DENIES.test(all) || !goesOn(text.slice(end, to))) return null;
  return {
    q,
    limit: '',
    written: '',
    unit: '',
    named: letters(name + text.slice(q.start, end).trim()),
    about: [],
    onlySame: true,
    signs: true,
    by: /(?:^|\s)by$/.test(lead),
    way: wayOf(all),
  };
}
function readPlain(text: string, q: Quantity, looseEnd: number | null): Plain | null {
  const [from, to] = sentenceAround(text, q.start, q.end);
  const before = text.slice(from, q.start);
  const end = looseEnd ?? q.end;
  const lead = before.replace(/\s+$/, '');
  const all = `${before} # ${text.slice(end, to)}`;
  // In "7.3 million parameters" the word belongs to that number.
  if (SCALES.test(all.replace(/\d ?[mbt]r?illions?(?!\p{L})/gu, ' '))) return null;

  // ---- the number and its unit
  const written = text.slice(q.start, end).trim();
  const number = NUMBER.exec(written)?.[0] ?? '';
  // In "from 1.9 to 2.8 GPa" the unit stands behind the second.
  const shared = q.unit && written === number ? NEXT_IN_LIST.exec(text.slice(end, to)) : null;
  const behind = shared ? unitBehind(text.slice(end + shared[0].length, to)) : written.slice(number.length).trim();
  const unit = behind ? plainUnit(behind) : null;
  const read =
    !!number && !!behind === !!q.unit && (!behind || (!!unit && !!q.unit && !q.unit.rest && compatible(unit, q.unit) && unit.scale.eq(q.unit.scale)));
  // In "1.246 ± 28 meV" the error has another unit than the value.
  if (q.errors.some((e) => e.plus.cmp(q.value.abs()) > 0)) return null;
  // In "2 and 3 eV" the unit of the first stands somewhere else.
  if (q.unit && !behind) return null;
  if (shared && !read) return null;

  // ---- what follows
  let after = shared ? '' : text.slice(end, to);
  const bracket = HARMLESS_BRACKET.exec(after);
  if (bracket && !q.errors.length) after = after.slice(bracket[0].length);
  if (!goesOn(after)) return null;
  if (/^\)/.test(after) && !/\([^()]*$/.test(before)) return null;

  // ---- what leads to it
  const part = lead.slice(Math.max(...[...lead.matchAll(/[,;:](?=\s)/g)].map((m) => m.index + 1), 0));
  const tail = after.split(/[,;:](?=\s)|\d/)[0];
  if (SCALES_NEAR.test(part) || SCALES_NEAR.test(tail)) return null;
  let limit: Plain['limit'] = '';
  const name = NAMED.exec(lead);
  if (name) {
    const ahead = lead
      .slice(0, name.index + (/^[\s(]/.test(name[0]) ? 1 : 0))
      .replace(/\($/, '')
      .trimEnd();
    if (NOT_ALONE.test(ahead) && !/[,;:]$/.test(ahead)) return null;
    limit = /[<≤≲]/.test(name[2]) ? '<' : /[>≥≳]/.test(name[2]) ? '>' : '';
  } else {
    const word = /(?:^|[\s(])(\p{L}+)$/u.exec(lead)?.[1];
    const said = LIMIT_WORDS.find(([re]) => re.test(lead));
    // "0.06 fm, 0.07 fm"
    const list = lead.endsWith(',') && lastNumber(lead.slice(0, -1))?.[0] === lead.length - 1;
    if (said) limit = said[1];
    else if (lead && !list && !(word && LEADS.has(word)) && !(NAME_FIRST.test(lead) && !NO_NAME.test(lead))) {
      // `is ~ 4.5 eV`
      const rough = /^(.*\p{L}) ?[~≈≃]$/u.exec(lead);
      if (!rough || !LEADS.has(/(\p{L}+)$/u.exec(rough[1])![1])) return null;
    }
    if (PART_OF.test(lead) || ELSEWHERE.test(lead)) return null;
    // "The value of 2Δ is", "the gap in 100 eV is"
    if ([...part.matchAll(/(?<![\p{L}\p{N}_^.{])\d[\d.]*(\p{L}[^\s,;:]*)/gu)].some((m) => !plainUnit(m[1])) || /(?:^|\s)in 10+ ?\S+ \p{L}+$/u.test(part))
      return null;
    // `-dV/dT is`, `1 - x is`, `2 E is`, `|x| is`: only words and names may stand between the number before and this one.
    const last = lastNumber(part);
    const between = last ? part.slice(last[0]) : part;
    if (
      last &&
      !/^\s*(?:at|to|by|from|in|with|and|or|until|for)$/.test(between) &&
      !IN_PASSING.test(last[1]) &&
      !/\p{L}{3}/u.test(between.replace(/(?:is|are|was|were|has|had|have|equals|gives|and|the|for)(?!\p{L})/gu, ''))
    )
      return null;
    const words = between.replace(new RegExp(String.raw`(?<=^|[\s(])(?:${NAME}|\p{L}[\p{L}\p{N}]*)(?= |$|\))`, 'gu'), ' ');
    if (/[-−–+*/×·|^=<>≤≥√∂⟨⟩±∝→\d]/.test(words.replace(/(?<=\p{L})[-–](?=\p{L})/gu, ''))) return null;
  }
  if (limit ? DENIES.test(all) : DENIES.test(part) || DENIES.test(tail.slice(0, 60))) return null;
  if ((q.bound || '') !== limit) return null;

  // "... and a gain of 12.7%." at the end is a result of its own.
  const rest = `${before} ${text.slice(end, to).replace(ANOTHER_RESULT, '')}`;
  return {
    q,
    limit,
    written: letters(written),
    unit: behind,
    named: nameOf(lead) && letters(nameOf(lead) + written),
    // "below" and "above" say the direction of a limit, and that is compared for itself.
    about: said(rest).filter((w) => !limit || !/^(?:below|above|less|more|than|least|most)$/.test(w)),
    onlySame: !read,
    by: /(?:^|\s)by$/.test(lead),
    way: wayOf(rest),
    // Powers of units are no signs, and hyphens stand between letters.
    signs: /[-−–|∣∝]/.test(rest.replace(/\^\{?[-−]\d(?:\/2)?\}?/g, '').replace(/(?<=\p{L})-(?=\p{L}{2})/gu, '')) || SAYS_SIGN.test(rest),
  };
}

// ---------------------------------------------------------------- a table
const HEAD_WORDS = String.raw`\p{L}[\p{L}]*(?:[ -]\p{L}+){0,6}`;
const HEAD = new RegExp(String.raw`^(${HEAD_WORDS}|${NAME}|${HEAD_WORDS},? ${NAME})(?: ?(?:\(([^()[\]]+|[^()[\]]*\([^()]*\))\)|\[([^[\]]+)\]))?$`, 'u');
/** In a head these say more than a name: the size of the numbers, their sign, or what was done to them. */
const NO_HEAD =
  /(?<!\p{L})(?:times|factors?|exponents?|power|in|per|uncertainty|std|sigma|spread|percent|percentage|change|ratio|relative|abs|mean|error|minus|negative|sign|decrease|reduction|loss|drop|down\p{L}*|lower\p{L}*|than|from|to|and|or|over|under|below|above)(?!\p{L})|(?<!\p{L})(?:SD|SE|SEM)(?!\p{L})/iu;
export interface Label {
  name: string;
  unit: string;
  ten: number;
  /** It says a unit or a power of ten. */
  says: boolean;
}
/** `10^{19} cm^{-3}`, `10^{-20}`, `GPa`. */
export function plainScale(text: string): { unit: string; ten: number } | null {
  const m = /^(?:× ?)?(?:10\^(?:\{([-−]?\d{1,3})\}|([-−]?\d{1,3}))(?: |$|(?=\/)))?(.*)$/u.exec(text.trim())!;
  const by = m[1] ?? m[2];
  const unit = m[3].trim().replace(/^\//, by === undefined ? '/' : '1/');
  if ((!unit && by === undefined) || (unit && !plainUnit(unit))) return null;
  return { unit, ten: by ? Number(by.replace('−', '-')) : 0 };
}
/** The head of a column or the name of a row, when it is a name and maybe a unit. */
export function plainLabel(text: string): Label | null {
  const m = HEAD.exec(text.trim());
  if (!m || SCALES.test(m[1]) || NO_HEAD.test(m[1]) || SAYS_SIGN.test(m[1].replace(/modulus(?! of)/i, ''))) return null;
  const bracket = m[2] ?? m[3];
  if (bracket === undefined) {
    // "Gap meV"
    const last = /[ ,_{]+([^ ,_{}]+)\}?$/u.exec(m[1])?.[1];
    return last && /\p{Lu}|[%°µμΩÅ]|^(?:nm|cm|mm|km|kg|mg|ms)$/u.test(last) && plainUnit(last) && !/^[A-Z]$/.test(last)
      ? null
      : { name: m[1], unit: '', ten: 0, says: false };
  }
  const scale = plainScale(bracket);
  return scale && { name: m[1], ...scale, says: true };
}
const NUMERIC_CELL = new RegExp(`${NUMBER.source}$`, 'u');
/** What may stand in a cell that isn't asked about: nothing, a dash for nothing, or something with numbers. */
const OTHER_CELL = /^(?:|–|—|\.\.\.|…|[-−(<>~≈]?\s?\d[^\p{L}]*)$/u;
const ROW = /^(?:|\p{L}[\p{L}\p{N}_{}'′. -]*|\d+(?:\.\d+)?)$/u;
/** The row of a p-value or of a count has numbers without the unit of the column. */
const NO_ROW = /(?<!\p{L})(?:[pnNRF]|df|numbers?|counts?|observations|samples|differences?|total|sum)(?![\p{L}_])/u;
const plainRow = (name: string) => ROW.test(name) && !SCALES.test(name) && !NO_HEAD.test(name) && !NO_ROW.test(name);
/** `meV`, but not the first letter of a name. */
const namesUnit = (word: string) => {
  const said = word.replace(/^[(["“]+|[)\].,;:"”]+$/g, '');
  return said.length > 1 && !!plainUnit(said);
};
/** Whether a caption says nothing about the size or the sign of the numbers. */
const quietCaption = (text: string) =>
  !SCALES.test(text) &&
  !text.split(/[\s,;:]+/).some(namesUnit) &&
  !/10\^|[([][^)\]]*[)\]]|(?<!\p{L})(?:except|percent|exponents?|errors?|brackets|parenthes[ei]s|negative|absolute|magnitudes?|signs?|given in|are in|is in|all in|times|factors?)(?!\p{L})|[%×]|\bin 1\d*0\b/iu.test(
    text,
  );

/**
 * The cells of a table that are written in the third way, by row and column. Nothing at all when the table isn't simple.
 * `odd` marks what holds commands that aren't known here, and `wide` what spans several columns or rows.
 */
export function plainCells(grid: { text: string; odd?: boolean; wide?: boolean }[][], caption: string): (Label | null)[][] | null {
  const [head, ...rows] = grid;
  if (!head || !rows.length || grid.some((row) => row.length !== head.length || row.some((c) => c.wide)) || head.some((c) => c.odd) || !quietCaption(caption))
    return null;
  const unitAt = head.findIndex((c, i) => i > 0 && /^units?$/i.test(c.text));
  // A power of ten alone is a second row of heads.
  if (rows.some((row) => row.some((c, i) => i > 0 && i !== unitAt && /^[(×·\s]*10\^\S*$/.test(c.text)))) return null;
  const labels = head.map((c, i) => (i === 0 && !c.text ? { name: '', unit: '', ten: 0, says: false } : i === unitAt ? null : plainLabel(c.text)));
  const names = head.map((c) => c.text.toLowerCase()).filter(Boolean);
  if (new Set(names).size !== names.length || head.slice(1).some((c) => !c.text)) return null;
  // A head that says more may speak about the column beside it, as "Factor" and "×10^3" do.
  // "in meV:" may speak about the rows below it.
  if (rows.some((row) => /^\W*in\s/i.test(row[0].text) || namesUnit(row[0].text) || row[0].text.split(/,\s/).slice(1).some(namesUnit))) return null;
  const more = (t: string) => /[×^√]|\d/.test(t) || NO_HEAD.test(t) || SCALES.test(t);
  if (labels.some((l, i) => i > 0 && i !== unitAt && !l && more(head[i].text)) || /[×^]|\d/.test(head[0].text)) return null;
  // Every row below has numbers, and nothing but numbers. A second row of heads or a line across the table has none.
  if (
    rows.some(
      (row) => !row.slice(1).some((c, i) => i + 1 !== unitAt && /\d/.test(c.text)) || row.slice(1).some((c, i) => i + 1 !== unitAt && !OTHER_CELL.test(c.text)),
    )
  )
    return null;
  const headSays = labels.some((l) => l?.says);
  return rows.map((row) => {
    // A mark or a command that isn't known may say something about all of the row.
    if (row.some((c) => c.odd)) return row.map(() => null);
    const own = plainRow(row[0].text) ? { name: row[0].text, unit: '', ten: 0, says: false } : headSays || unitAt > 0 ? null : plainLabel(row[0].text);
    const beside = unitAt > 0 ? (row[unitAt].text ? plainScale(row[unitAt].text) : null) : undefined;
    return row.map((c, i) => {
      const top = labels[i];
      if (!i || !own || !top || beside === null || !NUMERIC_CELL.test(c.text)) return null;
      const says = [top, own, beside && { ...beside, says: true }].filter((x) => x?.says);
      // A power of ten in the cell and in its head is one too many.
      if (says.length > 1 || (says[0]?.ten && /10\^/.test(c.text))) return null;
      return { name: `${top.name} ${own.name}`.trim(), unit: says[0]?.unit ?? '', ten: says[0]?.ten ?? 0, says: !!says.length };
    });
  });
}

const scaled = (q: Quantity, by: number, unit: Unit | null): Quantity => {
  const up = (d: Dec) => d.scale(by);
  return {
    ...q,
    value: up(q.value),
    quantum: up(q.quantum),
    errors: q.errors.map((e) => ({ ...e, plus: up(e.plus), minus: up(e.minus) })),
    total: q.total && up(q.total),
    unit,
    symbol: '',
  };
};
export function plainCell(text: string, q: Quantity, cell: PlainCell): Plain | null {
  if (q.bound) return null;
  const unit = cell.unit ? plainUnit(cell.unit) : null;
  if (cell.unit && !unit) return null;
  const number = NUMERIC_CELL.exec(text.slice(cell.from, cell.to))?.[0];
  if (!number || (q.start !== cell.from && !(number.startsWith('(') && q.start === cell.from + 1))) return null;
  return {
    q: scaled(q, cell.ten, unit),
    limit: '',
    written: `${number} ${cell.ten ? `10^${cell.ten} ` : ''}${cell.unit}`.trim(),
    unit: cell.unit,
    named: '',
    about: said(cell.names),
    onlySame: false,
    signs: false,
    by: false,
    way: 0,
  };
}

// ---------------------------------------------------------------- what can be said about two of them
const bare = (p: Plain): Quantity => ({ ...p.q, symbol: '' });
/** Both are the same result, whatever else the paper says. */
export function surelyAgree(a: Plain | null, b: Plain | null): boolean {
  if (!a || !b || a.by !== b.by || a.way * b.way < 0) return false;
  if (a.named && a.named === b.named) return true;
  if (a.limit !== b.limit) return false;
  if (a.written && a.written === b.written) return true;
  if (a.onlySame || b.onlySame) return false;
  const [x, y] = [bare(a), bare(b)];
  // 87.3% and 0.873
  if (!x.unit !== !y.unit && !(x.unit?.percent ? y.quantum.cmp(Dec.one) < 0 : y.unit?.percent && x.quantum.cmp(Dec.one) < 0)) return false;
  if (!x.unit && y.unit) return isOk(compare(scaled(x, 2, y.unit), y));
  return isOk(compare(x, y));
}

export type Differs = 'another error' | 'other digits' | 'another unit' | 'another power' | 'opposite sign' | 'other direction';
/** The words around both numbers are the same ones in the same order, so nothing there sets them apart. */
export const sameWords = (a: Plain, b: Plain) => a.about.length > 0 && a.about.length === b.about.length && a.about.every((w, i) => w === b.about[i]);

const raised = (unit: string) => unit.replace(/\^\{?\d\}?/g, '');

/** Whether two numbers can be told to differ in this way. */
export function surelyDiffer(a: Plain | null, b: Plain | null, how: Differs): boolean {
  if (!a || !b || a.onlySame || b.onlySame || !sameWords(a, b)) return false;
  const [x, y] = [a.q, b.q];
  if (!x.unit !== !y.unit || (a.limit !== b.limit && how !== 'other direction')) return false;
  const sameUnit = !x.unit || (compatible(x.unit, y.unit!) && x.unit.scale.eq(y.unit!.scale));
  switch (how) {
    case 'another unit':
      // The 2 in eV^2 may be the mark of a footnote.
      return !sameUnit && !maybeSame(x.unit!, y.unit!) && raised(a.unit) !== raised(b.unit);
    case 'another power':
      // Somewhere else the paper may say "in units of 10^-4".
      return /10\^/.test(a.written) === /10\^/.test(b.written);
    case 'another error':
      // Two errors in a row may be named in another order, one error may be one sigma or two, and 0.532(4) is 0.53(1) with a digit less.
      return (
        x.errors.length === 1 &&
        y.errors.length === 1 &&
        !x.errors[0].label &&
        !y.errors[0].label &&
        !KIND_OF_ERROR.test([...a.about, ...b.about].join(' ')) &&
        sameUnit &&
        x.value.eq(y.value) &&
        x.quantum.eq(y.quantum)
      );
    case 'opposite sign':
      return sameUnit && !a.signs && !b.signs && !a.limit;
    case 'other direction':
      return sameUnit && !!a.limit && !!b.limit;
    default:
      return true;
  }
}
