import type { Prose } from './prose.js';
import { HOLE } from './prose.js';
import {
  ALWAYS_ISE,
  BASE,
  pluralOf,
  BASE_ANY,
  CLAIMS,
  COMMON_ADJECTIVES,
  EITHER,
  EMPTY,
  KNOWN_SHORT,
  OPEN_PAIRS,
  PLURAL,
  SINGULAR,
  THIRD,
  THIRD_ANY,
  US_UK,
  WORDY,
} from './writingwords.js';

/** Our own rules for the writing in a paper, beside those of Harper. They only read text and know nothing of the editor. */
export type Area = 'spelling' | 'grammar' | 'clarity' | 'consistency';
export interface WritingMark {
  from: number;
  to: number;
  area: Area;
  rule: string;
  message: string;
  /** What could stand there instead. An empty one takes the words out. */
  fixes: string[];
  /** The word that a spelling mark is about. */
  word?: string;
  /** How far away a formula has to be for the mark to make sense. */
  near?: number;
}

const L = '\\p{L}\\p{N}';
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Whole words out of a list, the longest first. */
const oneOf = (words: Iterable<string>) =>
  [...words]
    .sort((a, b) => b.length - a.length)
    .map(esc)
    .join('|');
const whole = (inner: string, flags = 'gu') => new RegExp(`(?<![${L}'’-])(?:${inner})(?![${L}-])`, flags);
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** Gives a word the capitals of the one it takes the place of. */
export const likeIt = (was: string, now: string) =>
  was.length > 1 && was === was.toUpperCase() && was !== was.toLowerCase() ? now.toUpperCase() : /^\p{Lu}/u.test(was) ? capital(now) : now;

// ---------------------------------------------------------------- sentences
const SHORT =
  /(?:^|[^\p{L}])(?:e\.g|i\.e|etc|al|cf|vs|pert|exp|stat|syst|theor|expt|cont|corr|eff|max|min|avg|incl|excl|resp|approx|ca|viz|Figs?|Eqs?|Secs?|Sects?|Refs?|Tabs?|Chs?|Nos?|Vol|pp?|Dr|Prof|Mr|Mrs|Ms|St|Thm|Lem|Def|Prop|Cor|App|\p{Lu})$/u;
/** Where the sentences of one line start and end. */
export function sentencesOf(line: string): [from: number, to: number][] {
  const out: [number, number][] = [];
  let start = 0;
  const add = (end: number) => {
    let [a, b] = [start, end];
    while (a < b && /\s/.test(line[a])) a++;
    while (b > a && /\s/.test(line[b - 1])) b--;
    if (b > a) out.push([a, b]);
    start = end;
  };
  for (const m of line.matchAll(/[.!?]+["'”’)\]]*(?=\s+["'“‘([]*[\p{Lu}\p{N}])/gu)) {
    const before = line.slice(Math.max(0, m.index - 12), m.index);
    // A formula at the end is no initial, though it reads as a word with a capital.
    if (m[0][0] === '.' && SHORT.test(before)) continue;
    add(m.index + m[0].length);
  }
  add(line.length);
  return out;
}
const wordsOf = (s: string) => s.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu)?.length ?? 0;

// ---------------------------------------------------------------- one line at a time
const NOUN = oneOf(PLURAL.keys());
const NOUNS = oneOf(SINGULAR.keys());
const V = oneOf(THIRD.keys());
const VS = oneOf(BASE.keys());
/** Where a clause can start, with everything before it that has to be known. */
const START = `(?<=^|[.!?:;,—–]["”’)]?\\s|(?<![\\p{L}])(?:that|because|since|while|whereas|although|though|but|where|when|hence|thus|so)\\s)`;
/** Up to two words between "the" and the noun. */
const SOME = `(?:(?!(?:and|or|of|in|on|for|to|with|by|from|at|as|but|nor|two|three|four|five|six|several|many|few|both|all|which|that|whose|where|when|is|are|was|were|has|have)\\s)[\\p{Ll}-]+\\s){0,2}`;
/** Behind a noun, these show that the noun was the whole of it, and not the first half of "error sources". */
const ENDS = `(?=\\s+(?:is|are|was|were|has|have|had|can|could|may|might|will|would|should|must|do|does|did|of|in|on|for|with|from|to|at|by|as|and|or|but|that|which|who|when|where|while|because|if|than|we|it|they|works|${VS}|${V})(?![${L}-])|\\s*[.,;:)]|\\s*$)`;
const MANY = 'these|those|several|many|various|multiple|numerous|both|few|two|three|four|five|six|seven|eight|nine|ten|dozens of|hundreds of';
/** After these, "the model follow" is right. */
const WISHED =
  /\b(?:(?:requir|demand|insist|recommend|propos|ask|request|suggest|important|essential|necessary|vital|crucial|imperative|desirabl)\w*(?:\s\S+){0,3}\sthat|if|unless|whether|though|wish|lest)\s(?:\S+\s){0,2}$/i;
/** People in these may be meant one by one: "the group are". */
const TOGETHER = /^(?:group|pair|class|member|kind|type)$/i;

/** No sentence that starts with these is about the noun behind them. */
const NO_START =
  /^(?:The|These|Those|This|That|A|An|Our|Its|Their|To|For|In|On|Of|At|By|With|From|As|If|When|While|Where|Which|What|How|Who|Each|Every|One|None|Neither|Either|Both|All|Some|Any|No|Another|Between|Among|Under|Over|After|Before|Without|Within|Across|Per|Besides|Despite|Given|Using|Like|Unlike|Whether|Because|Since|Although|Though|But|And|Or|So|Thus|Hence|Here|There|Then|Also|We|It|They|He|She|You|I|Let|Does|Do|Did|Is|Are|Was|Were|Has|Have|Can|Could|Should|Would|May|Might|Must|Will|Number|Zed)$/;
/** Words behind "these" that are several already, or no things at all. */
const NOT_ONE =
  /(?:s|ed|ing|ly|ia|ta|ma|ca|la|na|ra|ae|i)$|^(?:people|criteria|phenomena|men|women|children|feet|teeth|mice|geese|fish|sheep|deer|staff|police|aircraft|spacecraft|offspring|matrices|vertices|indices|three|four|five|seven|eight|nine|both|latter|former|alone|again|then|also|same|other|even|here|there|that|which|where|when|more|once|never|often|always|together|themselves|either|neither|still|only|just|just|many|very|much|soon|now|thus|hence|will|must|should|could|would|might|have|were|does|taken|chosen|given|shown|combined|above|below|listed)$/i;

type Said = Omit<WritingMark, 'from' | 'to'> & { from?: number; to?: number };
interface Rule {
  re: RegExp;
  say(m: RegExpExecArray, line: string): Said | null;
}
const toMany = (n: string) => PLURAL.get(n.toLowerCase()) ?? n;
const toOne = (n: string) => SINGULAR.get(n.toLowerCase()) ?? n;
const MANY_OF: Record<string, string> = { is: 'are', was: 'were', has: 'have', does: 'do' };
const ONE_OF: Record<string, string> = { are: 'is', were: 'was', have: 'has', do: 'does' };
const plural = (v: string) => likeIt(v, MANY_OF[v.toLowerCase()] ?? BASE_ANY.get(v.toLowerCase()) ?? v);
const single = (v: string) => likeIt(v, ONE_OF[v.toLowerCase()] ?? THIRD_ANY.get(v.toLowerCase()) ?? v);
/** A mark on one group of a match. */
const at = (m: RegExpExecArray, n: number) => {
  const [from, to] = m.indices![n]!;
  return { from, to };
};
const agree = (m: RegExpExecArray, n: number, now: string, message: string): Said => ({
  ...at(m, n),
  area: 'grammar',
  rule: 'Agreement',
  message,
  fixes: [now],
  near: 0,
});
/** Something that is wrong wherever it stands. `$1` in the fix is the first group. */
const fixed = (inner: string, fix: string | ((m: RegExpExecArray) => string), message: string, rule = 'Usage', area: Area = 'grammar'): Rule => ({
  re: whole(inner, 'dgiu'),
  say: (m) => {
    const now = typeof fix === 'string' ? fix.replace(/\$(\d)/g, (_, n: string) => m[Number(n)] ?? '') : fix(m);
    return { area, rule, message, fixes: [likeIt(m[0][0], now)] };
  },
});
const HAS_ROOM = `(?:\\s${HOLE})?`;

const RULES: Rule[] = [
  // ------------------------------------------------ one or many
  {
    re: new RegExp(`${START}(?:the|our|their|its|each|every|this|a|an|that)\\s${SOME}(${NOUN})${HAS_ROOM}\\s(are|were|have|do|${V})(?![${L}-])`, 'dgiu'),
    say(m, line) {
      if (TOGETHER.test(m[1]) || (!/^are$/i.test(m[2]) && WISHED.test(line.slice(Math.max(0, m.index - 90), m.index)))) return null;
      return agree(m, 2, single(m[2]), `“${m[1]}” is one thing here, so it takes “${single(m[2])}”.`);
    },
  },
  {
    re: new RegExp(
      `${START}(?:the|our|their|its|these|those|all|both|some|many|several)\\s${SOME}(${NOUNS})${HAS_ROOM}\\s(is|was|has|does|${VS})(?![${L}-])`,
      'dgiu',
    ),
    say: (m) => agree(m, 2, plural(m[2]), `“${m[1]}” are several, so they take “${plural(m[2])}”.`),
  },
  {
    // "Values is" and "Machine learning models has" at the start of a sentence, where no word says how many there are.
    re: new RegExp(
      `(?<=^|[.!?]["”’)]?\\s)((?:\\p{Lu}[\\p{Ll}-]+\\s)?(?:[\\p{Ll}-]+\\s)?)(${NOUNS}|${oneOf([...SINGULAR.keys()].map(capital))})\\s(is|was|has|${VS})(?![${L}-])`,
      'dgu',
    ),
    say(m) {
      const [first = '', second = ''] = m[1].trim().split(' ');
      if (
        NO_START.test(first) ||
        (/ing$/i.test(first) && !/^(?:missing|existing|remaining|competing|resulting|training)$/i.test(first)) ||
        /^(?:of|and|or|to|the|a|an|for|with|by|in|on)$/.test(second)
      )
        return null;
      if (!m[1] && !/^\p{Lu}/u.test(m[2])) return null;
      return agree(m, 3, plural(m[3]), `“${m[2]}” are several, so they take “${plural(m[3])}”.`);
    },
  },
  {
    re: new RegExp(`(?:${START}|(?<=[.,;]\\sand\\s))(?:[Tt]he|[Oo]ur|[Aa]n?)\\s([A-Z]{2,6})\\s(are|were|have)(?![${L}-])`, 'dgu'),
    say: (m, line) =>
      /^(?:US|USA|UK|EU|UN|BBC)$/.test(m[1]) || WISHED.test(line.slice(0, m.index))
        ? null
        : agree(m, 2, single(m[2]), `“${m[1]}” is one thing here, so it takes “${single(m[2])}”.`),
  },
  {
    re: new RegExp(`(?<![${L}-])(in|the|of|these|those|our|for|with|by)\\s(to)\\s(${NOUNS})${ENDS}`, 'dgiu'),
    say: (m) => ({ ...at(m, 2), area: 'grammar', rule: 'Confused', message: 'The number is “two”.', fixes: ['two'] }),
  },
  {
    re: new RegExp(`(?<![${L}-])(large|small|huge|great|considerable|significant|substantial|vast)\\s(amount|number)\\sof(?![${L}-])`, 'dgiu'),
    say: (m, line) =>
      /(?:^|[^\p{L}])(?:an?|the|this|that|any|no|every|each|some|very|such|our|its|their|one|same|\p{Ll}+ly|and|or|as|so|too|how)\s$/iu.test(
        line.slice(0, m.index),
      )
        ? null
        : {
            area: 'grammar',
            rule: 'Article',
            message: `One ${m[2]} needs “a” in front of it.`,
            fixes: [likeIt(m[0][0], `a ${m[1].toLowerCase()} ${m[2]} of`), `${m[1]} ${m[2]}s of`],
          },
  },
  fixed('(?<=^|[.!?] )However (we|there|they|this|these|our)', 'However, $1', 'A comma goes after “however” at the start of a sentence.', 'Comma'),
  {
    re: new RegExp(
      `(?<![${L}-])(?<!(?:one|each|any|all|some|most|none|either|neither|which|out|half|part|both|two|three|factor)\\sof\\s)(${MANY})\\s((?:${oneOf(COMMON_ADJECTIVES)})\\s)?(${NOUN})${ENDS}`,
      'dgiu',
    ),
    say(m) {
      if (/^both$/i.test(m[1]) && /^\s+and\s/.test(m.input.slice(m.index + m[0].length))) return null;
      return agree(m, 3, toMany(m[3]), `“${m[1]}” goes with more than one: “${toMany(m[3])}”.`);
    },
  },
  {
    re: new RegExp(
      `(?<![${L}-])(many|several|both|few|each|either|neither|two|three|four|five)\\sof\\s(the|these|those|our|their|its)\\s(${NOUN})${ENDS}`,
      'dgiu',
    ),
    say: (m) => agree(m, 3, toMany(m[3]), `“${m[1]} of ${m[2]}” goes with more than one: “${toMany(m[3])}”.`),
  },
  {
    re: new RegExp(
      `(?<![${L}-])(this)\\s(${NOUNS})(?=\\s(?:is|are|was|were|have|has|shows?|suggests?|indicates?|agrees?|can|may|will|do|could|should|imply|implies|confirms?|allows?|gives?|depends?)(?![${L}-]))`,
      'dgiu',
    ),
    say: (m) => agree(m, 1, likeIt(m[1], 'these'), `“${m[2]}” are several, so “these” goes with them.`),
  },
  {
    re: new RegExp(
      `${START}(these|those)\\s(${NOUN})(?=\\s(?:is|was|has|shows|suggests|indicates|agrees|implies|confirms|allows|gives|depends)(?![${L}-]))`,
      'dgiu',
    ),
    say: (m) =>
      agree(
        m,
        1,
        likeIt(m[1], m[1].toLowerCase() === 'these' ? 'this' : 'that'),
        `“${m[2]}” is one thing, so “${m[1].toLowerCase() === 'these' ? 'this' : 'that'}” goes with it.`,
      ),
  },
  {
    re: new RegExp(`(?<![${L}-])(every|another|an?)\\s(${NOUNS})${ENDS}`, 'dgiu'),
    say: (m) => agree(m, 2, toOne(m[2]), `“${m[1]}” goes with one: “${toOne(m[2])}”.`),
  },
  {
    re: new RegExp(`${START}(this)\\s(are|were|have)(?![${L}-])`, 'dgiu'),
    say: (m, line) =>
      WISHED.test(line.slice(0, m.index))
        ? null
        : agree(m, 0, `${m[1]} ${single(m[2])}`, `“This” is one thing. Write “this ${single(m[2])}”, or “these ${m[2]}” for several.`),
  },
  {
    re: new RegExp(`(?<=^|[.!?]\\s)(that)\\s(are|were|have)(?![${L}-])`, 'dgiu'),
    say: (m) => agree(m, 0, `${m[1]} ${single(m[2])}`, `“That” is one thing. Write “that ${single(m[2])}”, or “those ${m[2]}” for several.`),
  },
  {
    re: new RegExp(`(?<![${L}-])(?<!(?:of|than|between)\\s)(these|those)\\s(is|was|has)(?![${L}-])`, 'dgiu'),
    say: (m) => agree(m, 0, `${m[1]} ${plural(m[2])}`, `“${capital(m[1].toLowerCase())}” are several, so they take “${plural(m[2])}”.`),
  },
  {
    re: new RegExp(`(?:${START}|(?<=[.,;]\\s(?:and|or)\\s))(it|this|he|she)\\s(${oneOf(THIRD_ANY.keys())}|do|are|were|have)(?![${L}-])`, 'dgiu'),
    say(m, line) {
      // "This increase" can be a thing, and "it increase" can't.
      if (WISHED.test(line.slice(0, m.index)) || (/^this$/i.test(m[1]) && !THIRD.has(m[2].toLowerCase()))) return null;
      return agree(m, 2, single(m[2]), `“${capital(m[1].toLowerCase())}” takes “${single(m[2])}”.`);
    },
  },
  {
    re: new RegExp(`(?<![${L}-])(we|they)\\s(${oneOf(BASE_ANY.keys())}|is|was|has|does)(?![${L}-])`, 'dgiu'),
    say: (m) => agree(m, 2, plural(m[2]), `“${capital(m[1].toLowerCase())}” takes “${plural(m[2])}”.`),
  },
  {
    re: new RegExp(`${START}the (rest|remainder) of (?:the|this|our) (${NOUN}) (are|were|have)(?![${L}-])`, 'dgiu'),
    say: (m) => agree(m, 3, single(m[3]), `The ${m[1].toLowerCase()} of one ${m[2]} is one thing, so it takes “${single(m[3])}”.`),
  },
  {
    re: new RegExp(`(?<![${L}-])(each)\\s(${NOUNS})(?=\\s(?:is|was|are|were|has|have|can|will|may)(?![${L}-]))`, 'dgiu'),
    say: (m) => agree(m, 2, toOne(m[2]), `“${m[1]}” goes with one: “${toOne(m[2])}”.`),
  },
  {
    re: new RegExp(`(?<![${L}-])(?<!(?:of|than|between|with)\\s)(these|those)\\s([a-z]{4,})(?=\\s(?:are|were|have)(?![${L}-]))`, 'dgiu'),
    say: (m) => (NOT_ONE.test(m[2]) ? null : agree(m, 2, pluralOf(m[2]), `“${m[1]}” goes with more than one: “${pluralOf(m[2])}”.`)),
  },
  {
    re: new RegExp(`(?<![${L}-])(the number of)\\s(?:[\\p{Ll}-]+\\s){1,2}(are|were|have)(?![${L}-])`, 'dgiu'),
    say: (m) =>
      /\b(?:that|which|and|who|we|they|there)\s/i.test(m[0]) ? null : agree(m, 2, single(m[2]), `“The number” is one thing, so it takes “${single(m[2])}”.`),
  },
  {
    re: new RegExp(`${START}(each|one|either) of (?:the|these|those|our)\\s(?:[\\p{Ll}-]+\\s){1,2}(are|were|have)(?![${L}-])`, 'dgiu'),
    say: (m) =>
      /\b(?:that|which|and|who|we|they)\s/i.test(m[0])
        ? null
        : agree(m, 2, single(m[2]), `“${capital(m[1].toLowerCase())}” is one, so it takes “${single(m[2])}”.`),
  },
  {
    re: new RegExp(
      `${START}the\\s(?:[\\p{Ll}-]+\\s)?(effect|result|value|size|length|mass|energy|influence|impact|role|quality|aim|purpose|goal|structure|shape|origin|presence|behaviou?r|importance|accuracy|precision|complexity|performance|choice|position|dependence|strength|cost|error|accuracy)\\s(?:of|on|in|for|at|between|from)\\s(?:(?!(?:and|or|that|which|whose|we|they|both|as|with|in|on|can|could|may|might|will|would|should|must|do|does|did|to|not|is|are|was|were|has|have|had)\\s)[\\p{Ll}-]+\\s){1,4}(are|were|have|${V})(?![${L}-])`,
      'dgiu',
    ),
    say: (m, line) =>
      WISHED.test(line.slice(0, m.index)) ? null : agree(m, 2, single(m[2]), `This is about “${m[1]}”, which is one thing, so it takes “${single(m[2])}”.`),
  },
  {
    re: new RegExp(`(?<![${L}-])(there)\\s(is|was)\\s(?:also\\s)?(?:(?:${MANY})\\s[\\p{Ll}]|(?:some\\s|no\\s)?(?:${NOUNS})${ENDS})`, 'dgiu'),
    say: (m) => agree(m, 2, plural(m[2]), `Several things follow, so it is “there ${plural(m[2])}”.`),
  },
  {
    re: new RegExp(`(?<![${L}-])(there)\\s(are|were)\\s(?:an?|one|another)\\s(?:[\\p{Ll}-]+\\s){0,2}(${NOUN})${ENDS}`, 'dgiu'),
    say: (m) =>
      /\b(number|set|range|pair|series|group|couple|few|lot|class|region|fraction|collection)\b/i.test(m[0]) ||
      /^\s+(?:and|or)\s|^,/.test(m.input.slice(m.index + m[0].length))
        ? null
        : agree(m, 2, single(m[2]), `One thing follows, so it is “there ${single(m[2])}”.`),
  },
  {
    re: new RegExp(`(?<![${L}-])less\\s(${NOUNS})${ENDS}`, 'dgiu'),
    say: (m) => ({
      from: m.index,
      to: m.index + 4,
      area: 'grammar',
      rule: 'Fewer',
      message: `“${m[1]}” can be counted, so there are fewer of them.`,
      fixes: [likeIt(m[0][0], 'fewer')],
    }),
  },
  {
    re: new RegExp(`(?<![${L}-])(number|couple|variety|series|handful|pair)\\sof\\s((?:${oneOf(COMMON_ADJECTIVES)})\\s)?(${NOUN})${ENDS}`, 'dgiu'),
    say: (m) => agree(m, 3, toMany(m[3]), `“${capital(m[1].toLowerCase())} of” goes with more than one: “${toMany(m[3])}”.`),
  },
  {
    re: new RegExp(`(?<![${L}-])(an? (?:\\p{Ll}+\\s)?(?:number|lot|couple|majority)) of\\s(?:[\\p{Ll}-]+\\s)?(?:${NOUNS})\\s(is|was|has)(?![${L}-])`, 'dgiu'),
    say: (m) => agree(m, 2, plural(m[2]), `“${capital(m[1].toLowerCase())}” means several, so it takes “${plural(m[2])}”.`),
  },
  {
    re: new RegExp(
      `(?<=^|[.!?:;,]\\s|\\s(?:that|where|while|as|and)\\s)(Figure|Fig\\.|Table|Section|Sec\\.|Chapter|Equation|Eq\\.|Ref\\.|Appendix|Theorem|Lemma)\\s(?:${HOLE}|[\\dA-Z][\\d.]*)\\s(${V}|list|present|summarize|compare|plot|report|display|depict|are|have)(?![${L}-])`,
      'dgu',
    ),
    say: (m, line) =>
      /(?:and|or)\s$/.test(line.slice(0, m.index)) ? null : agree(m, 2, single(m[2]), `“${m[1]}” is one thing here, so it takes “${single(m[2])}”.`),
  },
  {
    re: new RegExp(
      `${START}(?:the\\s|our\\s|these\\s)?${SOME}(${NOUNS}|we|they)\\s(claims|argues|reports|states|notes|finds|concludes)\\sthat(?![${L}-])`,
      'dgiu',
    ),
    say: (m) => agree(m, 2, plural(m[2]), `“${m[1]}” are several, so they take “${plural(m[2])}”.`),
  },
  {
    re: new RegExp(
      `${START}(?:the|our|its|this|a|an)\\s${SOME}(${NOUN})${HAS_ROOM}\\s(?:(increase|decrease|change|grow|work|vary)\\s(?:with|as|when|well)|(${oneOf([...THIRD_ANY.keys()].filter((v) => !THIRD.has(v)))})\\s[\\p{Ll}]{3,}ly)(?![${L}-])([^.;]*)`,
      'dgiu',
    ),
    // "The temperature increase with time is small" is about an increase. Without another verb it is what the temperature does.
    say: (m) =>
      new RegExp(`(?<![${L}-])(?:is|are|was|were|has|have|had|can|could|may|might|will|would|${VS}|[\\p{Ll}]+ed)(?![${L}-])`, 'u').test(m[4])
        ? null
        : agree(m, m[2] ? 2 : 3, single(m[2] ?? m[3]), `“${m[1]}” is one thing here, so it takes “${single(m[2] ?? m[3])}”.`),
  },
  // ------------------------------------------------ forms of verbs
  {
    re: whole(`(can|could|must|should|may|might|will|would|cannot)\\s(${oneOf(BASE_ANY.keys())})`, 'dgu'),
    say: (m) => ({
      ...at(m, 2),
      area: 'grammar',
      rule: 'VerbForm',
      message: `After “${m[1]}” the verb stands without an ending.`,
      fixes: [BASE_ANY.get(m[2])!],
    }),
  },
  {
    re: whole('(can|could|must|should|may|might|will|would|cannot)\\s(has|is|was|are|were|does|had|did)', 'dgu'),
    say(m) {
      const base = /^ha/.test(m[2]) ? 'have' : /^d/.test(m[2]) ? 'do' : 'be';
      return { ...at(m, 2), area: 'grammar', rule: 'VerbForm', message: `After “${m[1]}” it is “${base}”.`, fixes: [base] };
    },
  },
  {
    re: whole(
      `(do|does|did)\\s(not)\\s(${oneOf(BASE_ANY.keys())}|${oneOf([...THIRD.keys()].filter((v) => !/^(make|know|see|write|take|tell|become|give|lie)$/.test(v)).map((v) => (/e$/.test(v) ? `${v}d` : /[^aeiou]y$/.test(v) ? `${v.slice(0, -1)}ied` : `${v}ed`)))})`,
      'dgu',
    ),
    say(m) {
      const base = BASE_ANY.get(m[3]) ?? [...THIRD.keys()].find((v) => m[3] === `${v}d` || m[3] === `${v}ed` || m[3] === `${v.slice(0, -1)}ied`);
      return base ? { ...at(m, 3), area: 'grammar', rule: 'VerbForm', message: `After “${m[1]} not” the verb stands without an ending.`, fixes: [base] } : null;
    },
  },
  {
    re: new RegExp(`(?<![${L}-])(can|could|must|should|may|would|cannot)\\s(to)\\s(?=[\\p{Ll}])`, 'dgu'),
    say: (m) => ({ from: m.index, to: m.index + m[0].length - 1, area: 'grammar', rule: 'VerbForm', message: `No “to” goes with “${m[1]}”.`, fixes: [m[1]] }),
  },
  {
    re: whole(
      '(is|are|was|were)\\s(depend|depends|consists?|agrees?|belongs?|differs?|exists?|remains?|seems?|contains?|requires?|becomes?|happens?|occurs?)',
      'dgu',
    ),
    say: (m) => ({
      from: m.index,
      to: m.index + m[0].length,
      area: 'grammar',
      rule: 'VerbForm',
      message: `There are two verbs here. “${/^(is|was)$/.test(m[1]) ? (THIRD.get(m[2]) ?? m[2]) : (BASE.get(m[2]) ?? m[2])}” is enough.`,
      fixes: [/^(is|was)$/.test(m[1]) ? (THIRD.get(m[2]) ?? m[2]) : (BASE.get(m[2]) ?? m[2])],
    }),
  },
  {
    re: whole('(is|are|was|were)\\sconsisted\\sof', 'dgu'),
    say: (m) => {
      const now = { is: 'consists of', are: 'consist of' }[m[1]] ?? 'consisted of';
      return { area: 'grammar', rule: 'VerbForm', message: `Something consists of its parts, so it is “${now}”.`, fixes: [now] };
    },
  },
  {
    re: new RegExp(`${START}([Ww]e|[Tt]hey|I)\\s(seen|done|shown|been|given|taken|written|known|chosen|begun)(?![${L}-])`, 'dgu'),
    say: (m) => ({ ...at(m, 2), area: 'grammar', rule: 'VerbForm', message: `“${m[2]}” needs “have” in front of it.`, fixes: [`have ${m[2]}`] }),
  },
  {
    re: new RegExp(
      `(?<![${L}-])(have|has|had)\\s(showed|chose|gave|took|did|went|saw|knew|began|broke|drew|grew|threw|spoke|drove|rose|fell)(?![${L}-])`,
      'dgu',
    ),
    say(m) {
      const right: Record<string, string> = {
        showed: 'shown', chose: 'chosen', gave: 'given', took: 'taken', did: 'done', went: 'gone', saw: 'seen', knew: 'known', began: 'begun', broke: 'broken',
        drew: 'drawn', grew: 'grown', threw: 'thrown', spoke: 'spoken', drove: 'driven', rose: 'risen', fell: 'fallen',
      }; // prettier-ignore
      return { ...at(m, 2), area: 'grammar', rule: 'VerbForm', message: `After “${m[1]}” it is “${right[m[2]]}”.`, fixes: [right[m[2]]] };
    },
  },
  {
    re: whole(
      '(suggest|suggests|suggested|recommend|recommends|recommended|avoid|avoids|consider)\\sto\\s(use|apply|measure|compare|repeat|study|consider|include|replace|increase|reduce|take|make|perform|compute|add)',
      'dgu',
    ),
    say(m) {
      const ing = /e$/.test(m[2]) ? `${m[2].slice(0, -1)}ing` : `${m[2]}ing`;
      return { area: 'grammar', rule: 'VerbForm', message: `After “${m[1]}” it is “${ing}”.`, fixes: [`${m[1]} ${ing}`] };
    },
  },
  fixed('(want|wants|like|wish) to thanks', '$1 to thank', 'After “to” it is “thank”.', 'VerbForm'),
  fixed('(we|I|they) thank to', '$1 thank', 'You thank someone, without “to”.'),
  fixed('(we|I|they) (are|were|am) interesting in', '$1 $2 interested in', 'Someone who wants to know is interested. What they look at is interesting.'),
  // ------------------------------------------------ words that are taken for each other
  fixed('can not(?! only)', 'cannot', '“Cannot” is one word.'),
  fixed('and than (the|we|it|a|this|they)', 'and then $1', '“Than” compares. What comes next is “then”.', 'Confused'),
  fixed(', were (we|it|they|there)', ', where $1', '“Were” is a form of “be”. The place is “where”.', 'Confused'),
  fixed('in the other hand', 'on the other hand', 'It is “on the other hand”.'),
  fixed('on the other side,', 'on the other hand,', 'To set one thought against another, it is “on the other hand”.'),
  fixed('in the contrary', 'on the contrary', 'It is “on the contrary”.'),
  fixed('on the contrary to', 'contrary to', 'With something to compare to, it is “contrary to”.'),
  fixed('(is|are|was|were) same (as|for|in)', '$1 the same $2', '“Same” needs “the” in front of it.'),
  fixed('a same', 'the same', '“Same” goes with “the”.'),
  fixed('looses', 'loses', 'To lose has one o. “Loose” is the opposite of tight.', 'Confused'),
  fixed(
    '(is|are|was|were|be|mainly|mostly|primarily|largely|partly|probably) do to (the|a|an|its|their|this|these|our)',
    '$1 due to $2',
    '“Due to” is what names a cause.',
    'Confused',
  ),
  fixed(
    'it’s (own|value|values|parameters?|size|length|mass|derivatives?|effects?|results?|position|origin|maximum|minimum|properties|structure|shape|boundary|inverse)',
    'its $1',
    '“It’s” is short for “it is”. What belongs to it is “its”.',
    'Confused',
  ),
  fixed(
    'its (clear|possible|impossible|important|necessary|easy|difficult|hard|obvious|likely|unlikely|known|not|true) (that|to|if|whether|clear|possible|known|how|why)',
    'it is $1 $2',
    '“Its” means that something belongs to it. This is “it is”.',
    'Confused',
  ),
  fixed(
    'principle (component|components|investigator|investigators|axis|axes|value|values|quantum|curvature|curvatures|bundle|bundles|eigenvector|eigenvectors|author)',
    'principal $1',
    '“Principal” means the main one. A “principle” is a rule.',
    'Confused',
  ),
  fixed('(is|are|was|were|been|be) preformed', '$1 performed', '“Performed” means carried out.', 'Confused'),
  fixed('(as|than) (discussed|shown|described|mentioned|explained|defined) preciously', '$1 $2 previously', '“Previously” means before.', 'Confused'),
  // ------------------------------------------------ spaces and capitals
  {
    re: /(?<=\p{Ll}{3})[.](?=\p{Lu}\p{Ll}+(?:\s|,))/dgu,
    say(m, line) {
      const word = /\p{Ll}+$/u.exec(line.slice(0, m.index))![0];
      const next = /^\p{L}+/u.exec(line.slice(m.index + 1))![0];
      return {
        from: m.index - word.length,
        to: m.index + 1 + next.length,
        area: 'grammar',
        rule: 'SpaceAfterStop',
        message: 'A space goes after the full stop.',
        fixes: [`${word}. ${next}`],
      };
    },
  },
  {
    re: /(\p{L}{2,})\s+([,;.?!])(?=\s|$)/dgu,
    say: (m) => ({ area: 'grammar', rule: 'SpaceBefore', message: `No space goes before “${m[2]}”.`, fixes: [`${m[1]}${m[2]}`], near: 1 }),
  },
  {
    re: /(?<![\p{L}\p{N}@/.])(\p{Ll}{2,})([,;])(\p{Ll}{3,})(?=\s)/dgu,
    say: (m) => ({
      area: 'grammar',
      rule: 'SpaceAfter',
      message: `A space goes after the ${m[2] === ',' ? 'comma' : 'semicolon'}.`,
      fixes: [`${m[1]}${m[2]} ${m[3]}`],
      near: 1,
    }),
  },
  {
    re: /(?<=\p{Ll}{3}[.?]\s)([a-z][\p{Ll}'’]+|a)(?=\s)/dgu,
    say: (m, line) =>
      SHORT.test(line.slice(Math.max(0, m.index - 14), m.index - 2)) || /(?:^|\s)\p{Lu}\p{Ll}+[.]\s$/u.test(line.slice(Math.max(0, m.index - 14), m.index))
        ? null
        : { area: 'grammar', rule: 'Capital', message: 'A sentence starts with a capital letter.', fixes: [capital(m[1])] },
  },
];

const WORDY_FIX = new Map(WORDY);
const WORDY_RE = whole(oneOf(WORDY_FIX.keys()), 'giu');
const EMPTY_RE = new RegExp(`(?<![${L}])(?:${oneOf(EMPTY)})\\s+([${L}'’-]+)`, 'giu');
const PASSIVE = new RegExp(
  `\\b(?:am|is|are|was|were|be|been|being)\\s+(?:(?:not|never|also|already|often|always|being)\\s+)?(?:\\w+ly\\s+)?(\\w+ed|begun|broken|brought|built|chosen|cut|dealt|done|drawn|driven|found|given|grown|held|hidden|kept|known|laid|led|left|lost|made|meant|met|put|run|said|seen|sent|set|shown|shut|sought|spent|split|spread|taken|taught|thought|told|understood|undertaken|won|written)\\b`,
  'giu',
);
/** After "be" these say what something is like, and not what somebody did. */
const LIKE_THIS =
  /^(?:interested|needed|supposed|used|based|related|involved|located|detailed|advanced|experienced|limited|complicated|sophisticated|dedicated|determined|concerned|qualified|indeed|unbiased|biased|skewed|closed|embed|speed|need|exceed|proceed|fixed|bounded|connected|weighted|ordered|allowed|expected)$/i;
const LONGEST = 45;

export interface Wanted {
  passive?: boolean;
  /** On unless it is false. */
  long?: boolean;
}

/** What our own rules find in one line of prose. `cited` are the places of citations in it. */
export function lineMarks(line: string, cited: number[] = [], want: Wanted = {}): WritingMark[] {
  const out: WritingMark[] = [];
  if (line.length < 4) return out;
  const straight = line.replace(/'/g, '’');
  for (const { re, say } of RULES) {
    re.lastIndex = 0;
    for (let m = re.exec(straight); m; m = re.exec(straight)) {
      if (!m[0]) re.lastIndex++;
      const s = say(m, straight);
      const mark = s && { from: m.index, to: m.index + m[0].length, ...s };
      // Two rules can see the same slip.
      if (mark && !out.some((o) => o.from < mark.to && mark.from < o.to)) out.push(mark);
    }
  }
  for (const m of line.matchAll(WORDY_RE)) {
    const now = likeIt(m[0][0], WORDY_FIX.get(m[0].toLowerCase())!);
    out.push({
      from: m.index,
      to: m.index + m[0].length,
      area: 'clarity',
      rule: 'Wordy',
      message: `“${m[0]}” can be shorter: “${now}”.`,
      fixes: [now],
      near: 0,
    });
  }
  for (const m of line.matchAll(EMPTY_RE)) {
    const phrase = m[0].slice(0, m[0].length - m[1].length).trim();
    out.push({
      from: m.index,
      to: m.index + m[0].length,
      area: 'clarity',
      rule: 'Unneeded',
      message: `The sentence says the same without “${phrase}”.`,
      fixes: [/^\p{Lu}/u.test(phrase) ? capital(m[1]) : m[1]],
    });
  }
  if (want.passive)
    for (const m of line.matchAll(PASSIVE))
      if (!LIKE_THIS.test(m[1]))
        out.push({
          from: m.index,
          to: m.index + m[0].length,
          area: 'clarity',
          rule: 'Passive',
          message: 'This is in the passive voice. Naming who did it often reads more clearly.',
          fixes: [],
          near: 0,
        });
  for (const [a, b] of sentencesOf(line)) {
    const text = line.slice(a, b);
    if (want.long !== false) {
      const words = wordsOf(text);
      // The first words carry the mark, since a line under the whole sentence would drown the others.
      const first = /^\S+(?:\s+\S+)?/.exec(text)![0];
      if (words > LONGEST)
        out.push({
          from: a,
          to: a + first.length,
          area: 'clarity',
          rule: 'Long',
          message: `This sentence has ${words} words. Two shorter ones may be easier to follow.`,
          fixes: [],
          near: 0,
        });
    }
    CLAIMS.lastIndex = 0;
    const claim = CLAIMS.exec(text);
    if (claim && !cited.some((c) => c >= a && c <= b + 1))
      out.push({
        from: a + claim.index,
        to: a + claim.index + claim[0].length,
        area: 'clarity',
        rule: 'Claim',
        message: 'Readers may ask which studies. Add a citation, or say it as your own view.',
        fixes: [],
        near: 0,
      });
  }
  return out;
}

// ---------------------------------------------------------------- the whole paper
interface Seen {
  /** Where in the text. */
  from: number;
  to: number;
}
interface Use extends Seen {
  word: string;
  /** It is explained here. */
  told: boolean;
  /** Journals want an abstract to stand on its own, so what it explains is explained again later. */
  apart: boolean;
}
interface Variant extends Seen {
  /** What the ways of writing have in common. */
  key: string;
  /** Which of them this is. */
  way: string;
  word: string;
  /** How the word would be in another way. */
  other: Record<string, string>;
  /** It can only be told apart in this direction, so nothing follows when the other way is missing. */
  oneSided?: boolean;
}
/** What one file has that only makes sense next to the others. */
export interface Scan {
  uses: Use[];
  variants: Variant[];
  /** Abbreviations that a package explains. */
  told: string[];
}

const FROM_US = new Map(US_UK.map(([us, uk, only]) => [us, { uk, only }]));
const FROM_UK = new Map(US_UK.map(([us, uk, only]) => [uk, { us, only }]));
/** What the other side of the ocean writes for a word, in its own capitals. */
export const inWay = (word: string, way: 'us' | 'uk') => {
  const w = word.toLowerCase();
  const now = way === 'uk' ? FROM_US.get(w)?.uk : FROM_UK.get(w)?.us;
  return now ? likeIt(word, now) : word;
};
/** Words that Harper calls misspelled only because they are from the other side of the ocean. */
export const isVariant = (word: string) => FROM_US.has(word.toLowerCase()) || FROM_UK.has(word.toLowerCase());

const PAIR_OF = new Map(EITHER.flatMap((p) => p.map((w) => [w, p] as const)));
const PAIRS = new Map(OPEN_PAIRS.map((p) => [p.replace('-', ''), p]));
const REFS: [RegExp, string, Record<string, string>][] = [
  [/\b(Figures?|Figs?\.|figures?|figs?\.)(?=\s(?:Zed|\d))/gu, 'figure', { full: 'Figure', short: 'Fig.', small: 'figure', tiny: 'fig.' }],
  [/\b(Equations?|Eqs?\.|equations?|eqs?\.)(?=\s(?:Zed|\d))/gu, 'equation', { full: 'Equation', short: 'Eq.', small: 'equation', tiny: 'eq.' }],
  [/\b(Sections?|Secs?\.|sections?|secs?\.)(?=\s(?:Zed|\d))/gu, 'section', { full: 'Section', short: 'Sec.', small: 'section', tiny: 'sec.' }],
  [/\b(Tables?|Tabs?\.|tables?|tabs?\.)(?=\s(?:Zed|\d))/gu, 'table', { full: 'Table', short: 'Tab.', small: 'table', tiny: 'tab.' }],
];
const wayOfRef = (w: string) => (/^\p{Lu}/u.test(w) ? (w.endsWith('.') ? 'short' : 'full') : w.endsWith('.') ? 'tiny' : 'small');
const several = (w: string) => (w.endsWith('.') ? `${w.slice(0, -1)}s.` : `${w}s`);

/** Whether the long form of an abbreviation could be these words. */
const couldMean = (short: string, words: string) => {
  const first = (words.match(/[\p{L}\p{N}]+/gu) ?? []).map((w) => w[0].toUpperCase());
  return first.includes(short[0]);
};

/** Collects what one file says. `src` is its LaTeX, for what packages explain. */
export function scan(src: string, p: Prose): Scan {
  const { text } = p;
  const uses: Use[] = [];
  const abstract = /\\begin\{abstract\}[^]*?\\end\{abstract\}|\\abstract\s*\{(?:[^{}]|\{[^{}]*\})*\}/.exec(src);
  const apart = (at: number) => !!abstract && p.from[at] >= abstract.index && p.from[at] < abstract.index + abstract[0].length;
  for (const m of text.matchAll(/(?<![\p{L}\p{N}.@/-])[A-Z][A-Z0-9]{1,6}s?(?![\p{L}\p{N}@/(-]|\.\p{L})/gu)) {
    const word = m[0].replace(/s$/, '');
    if (/^[IVXL]+$/.test(word) || KNOWN_SHORT.has(word) || (/\d/.test(word) && word.replace(/\d/g, '').length < 3)) continue;
    const line = text.slice(text.lastIndexOf('\n', m.index) + 1, (text.indexOf('\n', m.index) + 1 || text.length + 1) - 1);
    // A line in capitals is a heading that shouts, and none of it is short for something.
    if (!/\p{Ll}/u.test(line)) continue;
    const before = text.slice(Math.max(0, m.index - 120), m.index);
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 120);
    const inBrackets =
      /[\p{L}\p{N}”’"]\s*\(\s*(?:or |the |hereafter |henceforth |abbreviated (?:as |to )?)?["“]?$/u.test(before) && /^["”]?\s*[),;]/.test(after);
    const long = /^\s*\(([^()\n]{3,110})\)/.exec(after);
    const told =
      (inBrackets &&
        couldMean(
          word,
          before
            .split(/[.;:\n]/)
            .at(-1)!
            .split(/\s+/)
            .slice(-word.length - 4)
            .join(' '),
        )) ||
      (!!long && /\s|-/.test(long[1].trim()) && couldMean(word, long[1].split(/\s/)[0]) && !/^(see|e\.g|i\.e|cf|Zed)/.test(long[1])) ||
      /^\s*(?:stands for|is short for|, short for|, which stands for|denotes the|means)\s/.test(after) ||
      /(?:abbreviated|called|known as|denoted|short:?|written)\s(?:as\s|by\s)?["“]?$/.test(before);
    uses.push({ word, from: m.index, to: m.index + m[0].length, told, apart: apart(m.index) });
  }
  const variants: Variant[] = [];
  const add = (key: string, way: string, from: number, to: number, other: Record<string, string>, oneSided = false) =>
    variants.push({ key, way, from, to, word: text.slice(from, to), other, oneSided });
  for (const m of text.matchAll(/\p{L}+(?:-\p{L}+)*/gu)) {
    const word = m[0];
    const w = word.toLowerCase();
    const end = m.index + word.length;
    if (w.length < 4) continue;
    if (!w.includes('-')) {
      const pair = PAIR_OF.get(w);
      if (pair) add(`pair ${pair[0]}`, w, m.index, end, { [w === pair[0] ? pair[1] : pair[0]]: likeIt(word, w === pair[0] ? pair[1] : pair[0]) });
      // "Bayesian" and "bayesian" inside of sentences. Only words made from names: "Green" and "green" are two words.
      if (
        /...(?:ian|ean|satz|sätze)$/u.test(w) &&
        !/\p{Lu}[\p{L}-]*\s$/u.test(text.slice(Math.max(0, m.index - 30), m.index)) &&
        /[\p{Ll},]\s$/u.test(text.slice(Math.max(0, m.index - 2), m.index)) &&
        !/^\s(?:\p{Lu}|\d|\()/u.test(text.slice(end, end + 2)) &&
        (word === w || word === capital(w))
      )
        add(`case ${w}`, word === w ? 'small' : 'capital', m.index, end, { small: w, capital: capital(w) });
      const [us, uk] = [FROM_US.get(w), FROM_UK.get(w)];
      if (us && !us.only) add('ocean', 'us', m.index, end, { uk: likeIt(word, us.uk) });
      else if (uk) add('ocean', 'uk', m.index, end, { us: likeIt(word, uk.us) }, !!uk.only);
      const ize = /^(\p{L}{3,})(i[sz])(e|es|ed|er|ers|ing|ation|ations)$/u.exec(w);
      if (ize && !ALWAYS_ISE.test(ize[1]) && !/^(?:s|pr|se|caps|overs|res|downs|unders)$/.test(ize[1])) {
        const way = ize[2] === 'iz' ? 'ize' : 'ise';
        add('ize', way, m.index, end, { [way === 'ize' ? 'ise' : 'ize']: likeIt(word, `${ize[1]}${way === 'ize' ? 'is' : 'iz'}${ize[3]}`) });
      }
      add(`join ${w.replace(/s$/, '')}`, 'closed', m.index, end, { hyphen: PAIRS.has(w) ? likeIt(word, PAIRS.get(w)!) : '' });
    } else if (/^\p{L}{2,}-\p{L}{3,}$/u.test(w) && !/^(?:re-(?:form|cover|sign|creat|collect|sort|lease|present|mark)|co-ops?$)/.test(w)) {
      add(`join ${w.replace('-', '').replace(/s$/, '')}`, 'hyphen', m.index, end, { closed: likeIt(word, w.replace('-', '')) });
    }
  }
  for (const pair of PAIRS.values()) {
    const [a, b] = pair.split('-');
    for (const m of text.matchAll(new RegExp(`(?<![\\p{L}-])${a} ${b}s?(?![\\p{L}-])`, 'giu')))
      add(`join ${a}${b}`, 'open', m.index, m.index + m[0].length, { closed: m[0].replace(' ', ''), hyphen: m[0].replace(' ', '-') });
  }
  for (const [re, key, ways] of REFS)
    for (const m of text.matchAll(re)) {
      // A sentence starts with the full word in many journals, whatever stands inside of it.
      if (/(?:^|\n|[.!?]\s+)$/.test(text.slice(Math.max(0, m.index - 3), m.index)) || text.lastIndexOf('\n', m.index) === m.index - 1) continue;
      const many = /s\.?$/.test(m[0]);
      add(`ref ${key}`, wayOfRef(m[0]), m.index, m.index + m[0].length, Object.fromEntries(Object.entries(ways).map(([k, v]) => [k, many ? several(v) : v])));
    }
  // "The data is" is as good as "the data are", but not in one paper with it.
  for (const m of text.matchAll(/(?<![\p{L}-])data\s(is|was|has|shows|suggests|indicates|are|were|have|show|suggest|indicate)(?![\p{L}-])/giu)) {
    // "Data set and data have been", and "one of the data is", say nothing about it.
    const verb = m[1].toLowerCase();
    const one = /^(?:is|was|has|\p{Ll}+s)$/u.test(verb);
    const from = m.index + m[0].length - m[1].length;
    add('data', one ? 'one' : 'many', from, m.index + m[0].length, one ? { many: plural(verb) } : { one: single(verb) });
  }
  for (const m of text.matchAll(/(?<![\p{L}\p{N}.,-])(\d{1,3}(?:,\d{3})+|\d{5,7})(?![\p{L}\p{N},]|\.\d)/gu)) {
    const comma = m[1].includes(',');
    add(
      'thousands',
      comma ? 'comma' : 'plain',
      m.index,
      m.index + m[1].length,
      comma ? { plain: m[1].replaceAll(',', '') } : { comma: m[1].replace(/\B(?=(\d{3})+$)/g, ',') },
    );
  }
  for (const m of text.matchAll(/(?<=\d ?)(%|\s(?:percent|per cent)(?!\p{L}))/gu))
    add('percent', m[0] === '%' ? 'sign' : 'word', m.index + (m[0] === '%' ? 0 : 1), m.index + m[0].length, { sign: '%', word: ' percent' });
  const told = [
    ...src.matchAll(
      /\\(?:newacronym|DeclareAcronym|acrodef|newglossaryentry|acro|newabbreviation)\b(?:\s*\[[^\]]*\])?\s*\{([^}]*)\}\s*(?:\[([^\]]*)\]\s*)?\{(?:([^{}]*))/g,
    ),
  ].flatMap((m) => [m[1], m[2], ...(m[3] ?? '').split(/[=,]/)].filter(Boolean).map((s) => s!.trim()));
  return { uses, variants, told };
}

export type Language = 'us' | 'uk' | null;
/** What the whole paper says, so that one file can be judged. */
export interface PaperWords {
  files: Map<string, WritingMark[]>;
  /** The side of the ocean that the paper is written on, as far as its words show it. */
  leans: Language;
}

/** A word as it stands somewhere else, with the capital and the plural of this one. */
const likeThe = (model: string, word: string) => likeIt(word, model.toLowerCase().replace(/s$/, '') + (/s$/.test(word) ? 's' : ''));
const WAYS: Record<string, string> = { us: 'American', uk: 'British' };

/**
 * Judges what only the whole paper can tell. `files` come in the order of the paper.
 * `language` is what the project is set to, if it is.
 */
export function wholePaper(files: [path: string, scan: Scan][], language: Language = null): PaperWords {
  const out = new Map<string, WritingMark[]>(files.map(([f]) => [f, []]));
  const mark = (file: string, m: WritingMark) => out.get(file)!.push(m);

  const told = new Set(files.flatMap(([, s]) => s.told));
  const uses = new Map<string, { file: string; use: Use }[]>();
  for (const [file, s] of files) for (const use of s.uses) uses.set(use.word, [...(uses.get(use.word) ?? []), { file, use }]);
  for (const [word, all] of uses) {
    if (told.has(word)) continue;
    const explained = all.filter((u) => u.use.told);
    const { from, to } = all[0].use;
    if (!explained.length && all.length > 1)
      mark(all[0].file, {
        from,
        to,
        area: 'consistency',
        rule: 'Unexplained',
        word,
        message: `“${word}” is never explained. Write it out the first time, with the short form behind it in brackets.`,
        fixes: [],
        near: 0,
      });
    for (const { file, use } of explained.filter((u) => !u.use.apart).slice(1))
      mark(file, {
        from: use.from,
        to: use.to,
        area: 'consistency',
        rule: 'ExplainedTwice',
        word,
        message: `“${word}” was explained before. From then on the short form is enough.`,
        fixes: [],
        near: 0,
      });
  }

  const groups = new Map<string, { file: string; v: Variant }[]>();
  for (const [file, s] of files)
    for (const v of s.variants) {
      const g = groups.get(v.key);
      if (g) g.push({ file, v });
      else groups.set(v.key, [{ file, v }]);
    }
  const count = (g: { v: Variant }[]) => {
    const n = new Map<string, number>();
    for (const { v } of g) n.set(v.way, (n.get(v.way) ?? 0) + 1);
    return n;
  };
  let leans = language;
  const ocean = count(groups.get('ocean') ?? []);
  if (!leans && ocean.size) leans = (ocean.get('uk') ?? 0) > (ocean.get('us') ?? 0) ? 'uk' : 'us';
  for (const [key, g] of groups) {
    const n = count(g);
    const joined = key.startsWith('join ');
    // "A cross-section measurement" of "the cross section" is right. Only the word in one piece can't be right beside them.
    if (joined && !n.has('closed')) continue;
    const set = key === 'ocean' && language;
    if (n.size < 2 && !set) continue;
    // The way that is used most stays. When two are even, the one that came first does.
    const most = set || [...n].sort((a, b) => b[1] - a[1])[0][0];
    for (const { file, v } of g) {
      if (v.way === most || (v.oneSided && !set && n.size < 2)) continue;
      if (joined && v.way !== 'closed' && most !== 'closed') continue;
      const now = v.other[most] || (joined ? likeThe(g.find((x) => x.v.way === most)!.v.word, v.word) : '');
      const say = () => {
        if (key === 'ocean')
          return set
            ? `This is ${WAYS[v.way]} spelling, and the paper is set to ${WAYS[most]} English.`
            : `This is ${WAYS[v.way]} spelling, and most of the paper is in ${WAYS[most]} English.`;
        if (key === 'ize') return `Most of the paper writes such words with -${most}, and this one has -${v.way}.`;
        if (key === 'percent') return most === 'sign' ? 'Elsewhere the paper writes % and not the word.' : 'Elsewhere the paper writes out percent.';
        if (key === 'data') return `Elsewhere the paper writes “data ${now}”. Both are right, and one paper keeps to one of them.`;
        return `Elsewhere the paper writes “${now}”.`;
      };
      mark(file, {
        from: v.from,
        to: v.to,
        area: 'consistency',
        rule: key === 'ocean' ? 'Ocean' : key === 'ize' ? 'IzeIse' : key.startsWith('ref') ? 'Reference' : key === 'percent' ? 'Percent' : 'Hyphen',
        message: say(),
        fixes: now ? [now] : [],
        near: 0,
      });
    }
  }
  return { files: out, leans };
}
