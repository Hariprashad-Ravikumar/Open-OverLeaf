import type { LintConfig, LocalLinter } from 'harper.js';
import { macrosIn, type Macro } from '../../../../shared/pagetext.js';
import { changeable, codeIn, HOLE, placeOf, proseOf, sound, type Prose } from '../../../../shared/prose.js';
import {
  inAbstract,
  isEither,
  isLabel,
  isVariant,
  likeIt,
  lineMarks,
  scan,
  sentencesOf,
  wholePaper,
  type Area,
  type Scan,
  type WritingMark,
} from '../../../../shared/writing.js';
import { HARPER, isRude } from './harperrules.js';
import { JARGON } from './jargon.js';
import { baseForms, FIRST_HALF } from './wordforms.js';
import { SCIENCE } from './sciencewords.js';

/** The kinds of English that Harper knows, as the project names them. */
export const DIALECTS: Record<string, number> = { 'en-US': 0, 'en-GB': 1, 'en-AU': 2, 'en-CA': 3 };

export interface Options {
  /** One of the kinds of English, or null when nobody said. */
  language: string | null;
  passive: boolean;
  long: boolean;
}
/** Something to look at, in places of the source. */
export interface PaperMark {
  from: number;
  to: number;
  area: Area;
  rule: string;
  message: string;
  /** LaTeX that could stand there instead. Empty for people to think about themselves, or when a change could take something hidden along. */
  fixes: string[];
  /** The words as they read, and some of what stands around them. */
  said: string;
  /** The LaTeX of the words and of what stands around them, to find them again after the text changed. */
  source: [before: string, words: string, after: string];
  /** The sentence around it, for a model to rewrite: letters before the start of the mark, and behind its end. */
  sentence: [before: number, after: number] | null;
  before: string;
  after: string;
}

export type ToWorker =
  /** `url` is where Harper's program is. */
  | { type: 'start'; url: string }
  | { type: 'options'; options: Options }
  /** The whole paper: its files in the order someone reads them, and the names of the people in its bibliography. */
  | { type: 'files'; files: [path: string, text: string][]; names: string[] }
  /** The text of the open file. It is read before all others. */
  | { type: 'text'; path: string; text: string; id: number };
export type FromWorker =
  /** How much of Harper has come, from 0 to 1. */
  | { type: 'fetching'; done: number }
  | { type: 'ready' }
  | { type: 'failed'; message: string }
  /** `id` is the one that came with the text, and 0 for a file that isn't open. `part` means that more of the file is to come. */
  | { type: 'marks'; path: string; id: number; marks: PaperMark[]; part?: boolean }
  /** Without a language set, whether the paper looks like English. */
  | { type: 'english'; yes: boolean }
  /** How much of the paper has been read, from 0 to 1. */
  | { type: 'progress'; done: number };

type Linter = Pick<LocalLinter, 'setup' | 'organizedLints' | 'setLintConfig' | 'getDefaultLintConfig' | 'setDialect' | 'isLikelyEnglish'>;

// ---------------------------------------------------------------- what Harper says
interface Raw {
  from: number;
  to: number;
  rule: string;
  fixes: string[];
}

/** A run of letters that is longer than any word, like a gene. Harper stops for good at one of some thousand letters. */
const NO_WORD = /\S{100,}/g;
/** Runs Harper on one line and turns its answer into plain data. Everything of Harper's is given back, or its memory grows with each line. */
async function ask(linter: Linter, line: string): Promise<Raw[]> {
  const out: Raw[] = [];
  const found = await linter.organizedLints(
    line.replace(/’/g, "'").replace(NO_WORD, (w) => HOLE + ' '.repeat(w.length - HOLE.length)),
    { language: 'plaintext' },
  );
  for (const [rule, lints] of Object.entries(found))
    for (const lint of lints) {
      const span = lint.span();
      const { start, end } = span;
      const text = line.slice(start, end);
      const fixes = lint.suggestions().map((s) => {
        const how = s.kind() as number;
        const now = s.get_replacement_text();
        s.free();
        return how === 1 ? '' : how === 2 ? text + now : now;
      });
      out.push({ from: start, to: end, rule, fixes });
      span.free();
      lint.free();
    }
  return out;
}

const SPELLING = 'SpellCheck';
const NOT_WORDS = /^(eqs?|figs?|refs?|secs?|tabs?|chs?|sects?|al|cf|vs|i\.e|e\.g|etc|resp|approx|syst|stat|et|ca|viz|appx|app|thm|lem|prop|cor|def)\.?$/i;
/** Words in LaTeX. */
export const toLatex = (s: string) =>
  s
    .replace(/[%&#_$]/g, '\\$&')
    .replace(/[’]/g, "'")
    .replace(/‘/g, '`')
    .replace(/“/g, '``')
    .replace(/”/g, "''")
    .replace(/—/g, '---')
    .replace(/–/g, '--')
    .replace(/…/g, '\\ldots{}');

/** How many letters have to change, with two that swapped places as one. */
function apart(a: string, b: string): number {
  let [older, old, now] = [[] as number[], Array.from({ length: b.length + 1 }, (_, i) => i), [] as number[]];
  for (let i = 1; i <= a.length; i++, [older, old, now] = [old, now, []]) {
    now[0] = i;
    for (let k = 1; k <= b.length; k++) {
      now[k] = Math.min(old[k] + 1, now[k - 1] + 1, old[k - 1] + (a[i - 1] === b[k - 1] ? 0 : 1));
      if (i > 1 && k > 1 && a[i - 1] === b[k - 2] && a[i - 2] === b[k - 1]) now[k] = Math.min(now[k], older[k - 2] + 1);
    }
  }
  return old[b.length];
}
/** How many letters one word has that the other doesn't. Most slips keep the letters and mix up their order. */
const strange = (a: string, b: string) => {
  const rest = [...b];
  let n = 0;
  for (const c of a) {
    const i = rest.indexOf(c);
    if (i < 0) n++;
    else rest.splice(i, 1);
  }
  return n + rest.length;
};
/** Slips are in these words more often than in any others. */
const OFTEN = new Set(
  'the and that with this from which were have are their there because between then than when where what into only also such these those other for not but can was has been its our they would could should will about after before through while during each both more most some very without within however therefore'.split(
    ' ',
  ),
);
/** Whether a piece that stands twice in a word was written once, as in "partioning". That is one slip and not two. */
const once = (word: string, x: string) => {
  const n = x.length - word.length;
  return n > 0 && [...word].some((_, i) => word.slice(0, i + n) + word.slice(i) === x);
};
/** The likeliest words first. People get the first letter right, and the number of a noun. */
const likely = (word: string, fixes: string[]) => {
  const far = (x: string) =>
    (once(word, x) ? 0.9 : apart(word, x) + strange(word, x) / 10) +
    (x[0] === word[0] ? 0 : 1) +
    (/s$/.test(x) === /s$/.test(word) ? 0 : 0.5) -
    (OFTEN.has(x) ? 1 : 0);
  const sorted = [...fixes].sort((a, b) => far(a) - far(b));
  // A word that is much further off only makes the choice harder.
  return sorted.filter((x) => far(x) <= far(sorted[0]) + 1);
};
/**
 * Whether a word looks like a slip of another one. Papers are full of words that no dictionary has, and most of them are
 * right. A slip is one letter away from the word that was meant, or two in the middle of a long one.
 */
const slipOf = (word: string, x: string) => {
  const n = apart(word, x);
  // In a short word every other word is close: "ret" is no slip of "rat", and "hte" is one of "the".
  if (word.length < 5) return n === 1 && OFTEN.has(x) && (strange(word, x) === 0 || word.length === 4);
  if (n !== 2 || word.length < 7 || word.slice(0, 2) !== x.slice(0, 2)) return n === 1;
  // Two letters that swapped places from further away, as in "emphazise", may be the last ones.
  return word.slice(-2) === x.slice(-2) || (strange(word, x) === 0 && [...word].filter((c, i) => c !== x[i]).length === 2);
};

/**
 * Slips that people make each time they write a word: two letters the wrong way round as in "recieve", one that should be
 * double as in "occured", and one of three vowels for another as in "seperate". No term of a field looks like that by chance.
 */
const habit = (word: string, x: string) => {
  if (word.length < 6 || apart(word, x) !== 1) return false;
  if (strange(word, x) === 0) return true;
  const single = (w: string) => w.replace(/(.)\1/g, '$1');
  return single(word) === single(x) || (word.length > 6 && word.length === x.length && word.replace(/[aei]/g, 'a') === x.replace(/[aei]/g, 'a'));
};
/** Nothing else is meant. */
const FINE: string[] = [];
/** A word in small letters, without what makes it somebody's. */
const bare = (word: string) => word.replace(/['’]s?$/u, '').toLowerCase();
/** Whether a word of the sciences is in our own lists, as it is or as the plural of one that is. */
const listed = (w: string): boolean =>
  JARGON.has(w) ||
  SCIENCE.has(w) ||
  (/[^s]s$/.test(w) &&
    [w.slice(0, -1), /es$/.test(w) ? w.slice(0, -2) : '', /ies$/.test(w) ? `${w.slice(0, -3)}y` : ''].some((x) => JARGON.has(x) || SCIENCE.has(x)));
/** "Organize" for "organise", and the other way round. */
const twinOf = (w: string) => w.replace(/i([sz])(e|es|ed|er|ers|ing|ation|ations)$/, (_, c: string, end: string) => `i${c === 's' ? 'z' : 's'}${end}`);
const americanOf = (w: string) => (/is(?:e|es|ed|er|ers|ing|ation|ations)$/.test(w) ? twinOf(w) : null);
const BRITISH = 'This is British spelling, and the paper is set to American English.';

// ---------------------------------------------------------------- the desk
const EMPTY: Prose = { text: '', from: [], to: [], holes: [], cites: [], hard: new Uint8Array() };
interface Line {
  /** Where it starts in the prose. */
  at: number;
  text: string;
  cites: number[];
  /** It has names or an address, and nothing to correct. */
  label: boolean;
}
interface File {
  text: string;
  id: number;
  prose: Prose;
  lines: Line[];
  scan: Scan;
  /** Words that start with a capital inside a sentence. */
  names: Set<string>;
  /** How often each word stands there, in small letters and without the s of a plural. */
  words: Map<string, number>;
  /** What was sent last, so that nothing is sent twice. */
  sent: string;
  /** Whether a place of the source is in an abstract. */
  abstract: (at: number) => boolean;
  done: boolean;
}
const MOST_FALLS = 20;
/** What a person can do about it. What a program says when it stops helps nobody. */
const STOPPED = 'The writing checker stopped while it was reading. Your text is as it was. You can try again.';
/** Paragraphs whose answer is kept. */
const KEPT = 8000;
/** The share of the small words that English can't do without. Harper's guess is thrown off by many names and symbols. */
const smallWords = (s: string) => {
  const words = s.toLowerCase().match(/\p{L}+/gu) ?? [];
  return words.filter((w) => /^(the|of|and|is|are|to|in|that|we|with|for|by|this|it|as|on|be|was|from|which|an|can)$/.test(w)).length / (words.length || 1);
};
/** Letters of which the language is guessed. */
const GUESS = 2000;

const RANK: Record<Area, number> = { spelling: 0, grammar: 0, consistency: 1, clarity: 2 };

/**
 * Reads a paper and says what to look at. It has no idea of the editor or of workers: messages come in through `hear`,
 * and answers go out through `tell`. `rest` lets new messages in between two paragraphs.
 */
export class Desk {
  private linter: Linter | null = null;
  private options: Options = { language: null, passive: false, long: true };
  private files = new Map<string, File>();
  private names = new Set<string>();
  private macros: Record<string, Macro> = {};
  private code = new Set<string>();
  /** Words in capitals that are short for nothing. */
  private labels = new Set<string>();
  private macroText = new Map<string, string>();
  private kept = new Map<string, Raw[]>();
  /** Words that Harper doesn't know, with what else could be meant. Those that are fine all the same have nothing. */
  private words = new Map<string, string[]>();
  /** Words that no dictionary has, whatever they are. */
  private foreign = new Set<string>();
  private open: string | null = null;
  private url = '';
  /** How often Harper stopped at something and had to start again. */
  private falls = 0;
  private running = false;
  private again = false;
  private dialect = 0;
  private english: boolean | null = null;
  /** How many paragraphs Harper has read. The rest came out of what is kept. */
  asked = 0;

  constructor(
    private load: (url: string) => Promise<Linter>,
    private tell: (m: FromWorker) => void,
    private rest: () => Promise<void>,
  ) {}

  hear(m: ToWorker) {
    switch (m.type) {
      case 'start':
        void this.start(m.url);
        return;
      case 'options':
        this.options = m.options;
        this.english = null;
        for (const f of this.files.values()) f.done = false;
        break;
      case 'files': {
        this.names = new Set(m.names.flatMap((n) => n.toLowerCase().split(/[\s-]+/)));
        const before = this.files;
        this.files = new Map();
        for (const [path, text] of m.files) {
          const was = before.get(path);
          // What someone types is newer than what was fetched.
          this.files.set(path, was && (path === this.open || was.text === text) ? was : this.fresh(text, 0, was));
        }
        const mine = this.open && before.get(this.open);
        if (mine && !this.files.has(this.open!)) this.files.set(this.open!, mine);
        for (const f of this.files.values()) f.done = false;
        break;
      }
      case 'text': {
        if (this.open && this.open !== m.path) {
          const was = this.files.get(this.open);
          if (was) was.id = 0;
        }
        this.open = m.path;
        const was = this.files.get(m.path);
        if (was?.text === m.text) ((was.id = m.id), (was.sent = ''), (was.done = false));
        else this.files.set(m.path, this.fresh(m.text, m.id, was));
      }
    }
    void this.run();
  }

  private fresh(text: string, id: number, was?: File): File {
    return {
      text,
      id,
      prose: EMPTY,
      lines: [],
      scan: { uses: [], variants: [], told: [], chapters: false },
      names: new Set(),
      words: new Map(),
      sent: was?.sent ?? '',
      abstract: inAbstract(text),
      done: false,
    };
  }

  private async start(url: string) {
    this.url = url;
    try {
      await this.fetch(0);
      this.tell({ type: 'ready' });
    } catch (e) {
      this.linter = null;
      return this.tell({ type: 'failed', message: (e as Error)?.message ?? String(e) });
    }
    void this.run();
  }

  /** Gets a Harper. */
  private async fetch(dialect: number) {
    const linter = await this.load(this.url);
    await linter.setup();
    this.linter = linter;
    await this.speak(dialect);
  }
  /**
   * What Harper says about a line. There may be text that it can't read, and then it never reads anything again. So a new
   * one takes its place, and only that line stays unread.
   */
  private async ask(line: string): Promise<Raw[]> {
    try {
      return await ask(this.linter!, line);
    } catch (e) {
      if (++this.falls > MOST_FALLS) throw e;
      await this.fetch(this.dialect);
      return [];
    }
  }

  /** Sets the kind of English, and the rules, which go back to where they were with it. */
  private async speak(dialect: number) {
    await this.linter!.setDialect(dialect);
    const rules: LintConfig = await this.linter!.getDefaultLintConfig();
    for (const rule in rules) rules[rule] = Object.hasOwn(HARPER, rule);
    await this.linter!.setLintConfig(rules);
    if (dialect === this.dialect) return;
    this.dialect = dialect;
    this.kept.clear();
    this.words.clear();
    this.foreign.clear();
  }

  private async run() {
    if (!this.linter) return;
    this.again = true;
    if (this.running) return;
    this.running = true;
    try {
      while (this.again) {
        this.again = false;
        await this.round();
      }
    } catch (e) {
      console.error(e);
      this.tell({ type: 'failed', message: STOPPED });
    } finally {
      this.running = false;
    }
  }

  /** The files, the open one first. */
  private order(): [string, File][] {
    const all = [...this.files];
    const at = all.findIndex(([p]) => p === this.open);
    return at > 0 ? [all[at], ...all.slice(0, at), ...all.slice(at + 1)] : all;
  }

  private async round() {
    this.read();
    const all = [...this.files];
    if (!all.length) return;
    const { language } = this.options;
    if (!language) {
      if (this.english === null) {
        const sample = all
          .map(([, f]) => f.prose.text.replaceAll(HOLE, '').replace(NO_WORD, ''))
          .join('\n')
          .slice(0, GUESS);
        this.english = sample.length < 200 || smallWords(sample) > 0.2 || (await this.linter!.isLikelyEnglish(sample));
        this.tell({ type: 'english', yes: this.english });
      }
      if (!this.english) return;
    }
    const leans = wholePaper(all.map(([p, f]) => [p, f.scan])).leans;
    const dialect = language ? (DIALECTS[language] ?? 0) : leans === 'uk' ? 1 : 0;
    if (dialect !== this.dialect) await this.speak(dialect);

    const todo = this.order().filter(([, f]) => !f.done);
    const letters = todo.reduce((n, [, f]) => n + f.prose.text.length, 0) || 1;
    let read = 0;
    let last = Date.now();
    let told = last;
    for (const [path, f] of todo) {
      for (const line of f.lines) {
        read += line.text.length;
        if (line.text.length > 1 && !this.kept.has(line.text)) {
          this.keep(line.text, await this.ask(line.text));
          this.asked++;
          for (const r of this.kept.get(line.text)!) if (r.rule === SPELLING) await this.judge(line.text.slice(r.from, r.to));
        }
        const now = Date.now();
        if (now - last < 30) continue;
        await this.rest();
        last = Date.now();
        // Something newer came in. It starts over, and what is kept makes that quick.
        if (this.again) return;
        if (now - told > 700) {
          told = now;
          this.tell({ type: 'progress', done: read / letters });
          if (f.id) this.send(path, f, this.marks(path, f), true);
        }
      }
      f.done = true;
      this.send(path, f, this.marks(path, f));
    }
    // One file can change what is right in the others: which spelling most of the paper has, and what was explained before.
    const whole = this.whole();
    for (const marks of whole.files.values())
      for (const { rule, word } of marks)
        if (rule === 'Unexplained' && word!.length > 3 && !this.labels.has(word!) && !(await this.ask(word!.toLowerCase())).some((r) => r.rule === SPELLING))
          this.labels.add(word!);
    for (const [path, f] of this.order()) this.send(path, f, this.marks(path, f, whole));
    this.tell({ type: 'progress', done: 1 });
  }

  /** Turns the files that are new into prose. */
  private read() {
    for (const [path, f] of this.files) {
      const mine = JSON.stringify([macrosIn([f.text]), [...codeIn([f.text])]]);
      if (this.macroText.get(path) === mine) continue;
      this.macroText.set(path, mine);
      const texts = [...this.files.values()].map((x) => x.text);
      this.macros = macrosIn(texts);
      this.code = codeIn(texts);
      for (const x of this.files.values()) x.prose = EMPTY;
    }
    for (const f of this.files.values()) {
      if (f.prose !== EMPTY) continue;
      f.prose = proseOf(f.text, this.macros, this.code);
      f.done = false;
      f.lines = [];
      let at = 0;
      let c = 0;
      for (const text of f.prose.text.split('\n')) {
        const cites: number[] = [];
        for (; c < f.prose.cites.length && f.prose.cites[c] <= at + text.length; c++) cites.push(f.prose.cites[c] - at);
        f.lines.push({ at, text, cites, label: isLabel(text) });
        at += text.length + 1;
      }
      f.scan = scan(f.text, f.prose);
      f.names = new Set();
      f.words = new Map();
      for (const m of f.prose.text.matchAll(/(?<![\p{L}\p{N}])\p{L}[\p{L}\p{M}’'-]*/gu)) {
        const low = bare(m[0]).replace(/s$/, '');
        f.words.set(low, (f.words.get(low) ?? 0) + 1);
        if (/^\p{Lu}/u.test(m[0]) && /[\p{L}\p{N},;)’]\s$/u.test(f.prose.text.slice(Math.max(0, m.index - 2), m.index))) f.names.add(m[0]);
      }
    }
  }

  private keep(line: string, marks: Raw[]) {
    if (this.kept.size >= KEPT) this.kept.delete(this.kept.keys().next().value!);
    this.kept.set(line, marks);
  }

  /** What there is to say about a word that Harper doesn't know. That takes Harper's word on the words it could be made from. */
  private async judge(word: string): Promise<void> {
    const w = bare(word);
    if (this.words.has(w)) return;
    if (listed(w)) return void this.words.set(w, FINE);
    const [alone] = (await this.ask(w)).filter((r) => r.rule === SPELLING && r.to - r.from === w.length);
    if (!alone) return void this.words.set(w, FINE);
    this.foreign.add(w);
    const fixes = alone.fixes.filter((x) => /^[\p{Ll}'’-]+$/u.test(x));
    const forms = baseForms(
      w,
      fixes.some((x) => apart(w, x) === 1),
    );
    const line = [...new Set(forms.flatMap((f) => f.split('+')))].join(', ');
    const unknown = new Set((line ? await this.ask(line) : []).filter((r) => r.rule === SPELLING).map((r) => line.slice(r.from, r.to)));
    const known = (x: string) => listed(x) || !unknown.has(x);
    // A name in small letters, like "gaussian" or "python", is no slip of the fingers.
    const name = alone.fixes.some((x) => x !== w && x.toLowerCase() === w);
    this.words.set(w, name || forms.some((f) => f.split('+').every(known)) || !fixes.some((x) => slipOf(w, x)) ? FINE : fixes);
  }

  /** What a word that isn't in the dictionary was meant to be. Null when it is likely to be right. */
  private slip(word: string, line: string, at: number): string[] | null {
    const w = word.replace(/['’]s$/u, '');
    const low = bare(word);
    // A piece of a word that Harper cuts at a letter it doesn't know.
    if (/\p{L}$/u.test(line.slice(0, at)) || /^\p{L}/u.test(line.slice(at + word.length))) return null;
    if (w.length < 3 || /[\d.]/.test(w) || !/\p{Ll}/u.test(w.replace(/s$/, '')) || /\p{Ll}\p{Lu}/u.test(w) || NOT_WORDS.test(w)) return null;
    // A letter from another alphabet, or a capital and an accent: a word from another language, or a name.
    if (/[^\p{Script=Latin}\p{P}]|[æœ]/u.test(w) || (/^\p{Lu}/u.test(w) && /[^A-Za-z'’-]/.test(w))) return null;
    const fixes = this.words.get(low);
    if (!fixes?.length || this.names.has(low) || isVariant(w) || isEither(w)) return null;
    // "Teleogryllus oceanicus", or "T. oceanicus" from then on.
    if (
      /(?:\p{Lu}\.|\p{Lu}\p{Ll}{2,}(?:us|a|um|is|es|ys|on|as|ops|yx|ix|ax))\s$/u.test(line.slice(0, at)) &&
      /(?:us|um|is|ii?|ae?|es|e|ens|ans|oides|er|ax|ix)$/.test(w)
    )
      return null;
    // "Socio" in "socio-technical".
    if (line[at + word.length] === '-' && FIRST_HALF.test(w)) return null;
    // Which of "organise" and "organize" is right, another rule says.
    if (/i[sz](?:e|es|ed|er|ers|ing|ation|ations)$/.test(low)) {
      const twin = twinOf(low);
      if (listed(twin) || fixes.includes(twin)) return null;
    }
    if (/^\p{Lu}/u.test(w)) {
      // A heading may have a capital on every word.
      const heading = !/[.!?:;,]["”’)]*\s*$/.test(line) && (line.match(/(?:^|\s)\p{Lu}/gu)?.length ?? 0) > 2;
      // "Kullback-Leibler", "(Draine)" and "Yanting Zhao" are names.
      const inside =
        /(?:[\p{L}\p{N},;)’&]\s|[-(])$/u.test(line.slice(0, at)) ||
        /^(?:-\p{Lu}|\s\p{Lu}\p{Ll}|,?\s\p{Lu}(?:\.|\s\p{Lu})|\s(?:et al|and \p{Lu}|& |\(\d{4}))/u.test(line.slice(at + word.length));
      if (inside && !heading) return null;
      if (!inside && [...this.files.values()].some((f) => f.names.has(w))) return null;
      // It may be a name after all, so it has to be close.
      if (!fixes.some((x) => apart(low, x) === 1 && low.length > 4)) return null;
    }
    // What a paper writes three times is a term of its field, unless only one letter is wrong in a word that everybody uses.
    if (this.uses(low) >= 3 && !fixes.some((x) => OFTEN.has(x) || this.uses(x) > 0 || habit(low, x))) return null;
    const own = (x: string) => this.uses(x) > 0;
    return likely(low, fixes)
      .filter((x) => !isRude(x, own))
      .map((x) => likeIt(w, x) + word.slice(w.length));
  }
  /** How often a word stands in the paper, whatever its capitals and its number. */
  private uses(word: string): number {
    const w = word.replace(/s$/, '');
    let n = 0;
    for (const f of this.files.values()) n += f.words.get(w) ?? 0;
    return n;
  }

  /**
   * Whether a word in small letters is a name, like `\pkg{brms}` or lavaan. It has a command of its own, or no dictionary
   * has it and the paper writes it small in other places too.
   */
  private isName({ prose: p, text }: File, m: WritingMark): boolean {
    const { from } = placeOf(p, m.from, m.to);
    if (/\{\s*(?:\\[A-Za-z]+\s+)?$/.test(text.slice(Math.max(0, from - 30), from)) && /^[\p{L}\p{N}._-]+\s*\}/u.test(text.slice(from, from + 60))) return true;
    const word = bare(p.text.slice(m.from, m.to));
    if (!this.foreign.has(word)) return false;
    const small = new RegExp(`(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, 'gu');
    let n = 0;
    for (const f of this.files.values()) for (const _ of f.prose.text.matchAll(small)) if (++n > 1) return true;
    return false;
  }

  private whole() {
    const { language } = this.options;
    const kind = language === 'en-US' ? 'us' : language === 'en-GB' || language === 'en-AU' ? 'uk' : null;
    const paper = wholePaper(
      [...this.files].map(([p, f]) => [p, f.scan]),
      kind,
    );
    // Canadian English takes some words from each side.
    if (language === 'en-CA')
      for (const [p, list] of paper.files)
        paper.files.set(
          p,
          list.filter((m) => m.rule !== 'Ocean'),
        );
    return paper;
  }

  /** Everything there is to say about a file, in the order of its source. */
  private marks(path: string, f: File, whole = this.whole()): PaperMark[] {
    const { prose } = f;
    const labels = f.lines.filter((l) => l.label).map((l) => [l.at, l.at + l.text.length]);
    const all: (WritingMark & { theirs?: boolean })[] = (whole.files.get(path) ?? []).filter((m) => !labels.some(([a, b]) => m.from >= a && m.to <= b));
    for (const line of f.lines) {
      if (line.label) continue;
      const at = (m: WritingMark, theirs = false) => all.push({ ...m, from: m.from + line.at, to: m.to + line.at, theirs });
      for (const m of lineMarks(line.text, line.cites, this.options)) at(m);
      const raw = this.kept.get(line.text) ?? [];
      for (const r of raw) {
        const word = line.text.slice(r.from, r.to);
        if (r.rule === SPELLING) {
          const twin = this.options.language === 'en-US' ? americanOf(bare(word)) : null;
          if (twin && (listed(twin) || r.fixes.some((x) => x.toLowerCase() === twin)))
            at({ from: r.from, to: r.to, area: 'consistency', rule: 'Ocean', message: BRITISH, fixes: [likeIt(word, twin)], near: 1 }, true);
          const fixes = this.slip(word, line.text, r.from);
          if (fixes)
            at(
              {
                from: r.from,
                to: r.to,
                area: 'spelling',
                rule: 'Spelling',
                word,
                message: `The checker doesn’t know “${word}”.`,
                fixes,
                near: 1,
              },
              true,
            );
          continue;
        }
        const rule = HARPER[r.rule];
        const found = { text: word, before: line.text.slice(0, r.from), after: line.text.slice(r.to), fixes: r.fixes };
        if (!rule || (rule.when && !rule.when(found))) continue;
        const { area, say } = rule;
        at(
          {
            from: r.from,
            to: r.to,
            area,
            rule: r.rule,
            message: typeof say === 'string' ? say : say(found),
            fixes: (rule.fix?.(found) ?? r.fixes).filter((x) => !isRude(x)).slice(0, 3),
            ...(area === 'spelling' && { near: 1 }),
          },
          true,
        );
      }
    }
    // Where two marks lie on the same words, the one that matters more stays, and ours before Harper's.
    all.sort((a, b) => RANK[a.area] - RANK[b.area] || Number(!!a.theirs) - Number(!!b.theirs) || a.from - b.from);
    const taken = new Set<number>();
    const out: PaperMark[] = [];
    for (const m of all) {
      if (!sound(prose, m.from, m.to, m.near ?? 2)) continue;
      if (m.rule === 'Capital' && this.isName(f, m)) continue;
      // A label in capitals, like "the STATIC group", stands for the word that it is.
      if (m.rule === 'Unexplained' && this.labels.has(m.word!)) continue;
      // Abstracts have no citations.
      if (m.rule === 'Claim' && f.abstract(prose.from[m.from])) continue;
      // \Option{size}\index{size} says a word twice in the source, and the reader sees it once.
      if (m.rule === 'RepeatedWords' && !/\s/.test(f.text.slice(prose.from[m.from], prose.to[m.to - 1]))) continue;
      if (m.rule !== 'Long') {
        let free = true;
        for (let k = m.from; k < m.to && free; k++) free = !taken.has(k);
        if (!free) continue;
        for (let k = m.from; k < m.to; k++) taken.add(k);
      }
      out.push(this.placed(f, m));
    }
    return out.sort((a, b) => a.from - b.from || a.to - b.to);
  }

  private placed({ prose: p, text }: File, m: WritingMark): PaperMark {
    const { from, to } = placeOf(p, m.from, m.to);
    const said = p.text.slice(m.from, m.to);
    const start = p.text.lastIndexOf('\n', m.from - 1) + 1;
    const end = (p.text.indexOf('\n', m.to) + 1 || p.text.length + 1) - 1;
    const seen = (a: number, b: number) => p.text.slice(a, b).replaceAll(HOLE, '…');
    const before = seen(Math.max(start, m.from - 40), m.from);
    const after = seen(m.to, Math.min(end, m.to + 50));
    const around = m.area === 'spelling' ? undefined : sentencesOf(p.text.slice(start, end)).find(([a, b]) => start + a <= m.from && start + b >= m.to);
    const whole = around && placeOf(p, start + around[0], start + around[1]);
    return {
      from,
      to,
      sentence: whole && whole.from <= from && whole.to >= to ? [from - whole.from, whole.to - to] : null,
      area: m.area,
      rule: m.rule,
      message: m.message,
      fixes: changeable(p, m.from, m.to) ? [...new Set(m.fixes)].slice(0, 3).map(toLatex) : [],
      said,
      source: [text.slice(Math.max(0, from - 40), from), text.slice(from, to), text.slice(to, to + 40)],
      before: m.from - 40 > start ? before.replace(/^\S*\s/, '') : before,
      after: m.to + 50 < end ? after.replace(/\s\S*$/, '') : after,
    };
  }

  private send(path: string, f: File, marks: PaperMark[], part = false) {
    const now = JSON.stringify([f.id, marks, part]);
    if (now === f.sent) return;
    f.sent = now;
    this.tell({ type: 'marks', path, id: f.id, marks, ...(part && { part }) });
  }
}
