import type { LintConfig, LocalLinter } from 'harper.js';
import { macrosIn, type Macro } from '../../../../shared/pagetext.js';
import { changeable, HOLE, placeOf, proseOf, sound, type Prose } from '../../../../shared/prose.js';
import { isVariant, lineMarks, scan, sentencesOf, wholePaper, type Area, type Scan, type WritingMark } from '../../../../shared/writing.js';
import { SINGULAR } from '../../../../shared/writingwords.js';
import { JARGON } from './jargon.js';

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
  kind: string;
  rule: string;
  message: string;
  fixes: string[];
}

/** Rules that are wrong about papers more often than right, or that say what one of our own says better. */
const OFF = `OxfordComma NoOxfordComma NoFrenchSpaces Spaces Dashes NumericRangeEnDash DisjointPrefixes LongSentences UseEllipsisCharacter MergeWords
  CompoundNouns SplitWords OrthographicConsistency SentenceCapitalization WrongNegative Overall Excellent MissingTo MissingPreposition RedundantFirsts TransposedSpace
  EllipsisLength UseTitleCase SpelledNumbers BoringWords AvoidContractions CurrencyPlacement Hedging FillerWords UnclosedQuotes PossessiveNoun`.split(/\s+/);
/** Things that are never several in English. Harper has more of them, and is wrong about "spacings" and "couplings". */
const NEVER_MANY =
  /^(informations|equipments|softwares|hardwares|researches|evidences|knowledges|feedbacks|literatures|advices|datas|furnitures|progresses|homeworks|trainings)$/i;

/** Runs Harper on one line and turns its answer into plain data. Everything of Harper's is given back, or its memory grows with each line. */
async function ask(linter: Linter, line: string): Promise<Raw[]> {
  const out: Raw[] = [];
  const found = await linter.organizedLints(line.replace(/’/g, "'"), { language: 'plaintext' });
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
      out.push({ from: start, to: end, kind: lint.lint_kind(), rule, message: lint.message(), fixes });
      span.free();
      lint.free();
    }
  return out;
}

const AREAS: Record<string, Area> = {
  Spelling: 'spelling',
  Typo: 'spelling',
  Readability: 'clarity',
  Redundancy: 'clarity',
  Style: 'clarity',
  Enhancement: 'clarity',
  Formatting: 'clarity',
  Regionalism: 'consistency',
};
const NOT_WORDS = /^(eqs?|figs?|refs?|secs?|tabs?|chs?|sects?|al|cf|vs|i\.e|e\.g|etc|resp|approx|syst|stat|et|ca|viz|appx|app|thm|lem|prop|cor|def)\.?$/i;
/** With one of these in front, a word that is known is still a word. */
const PREFIX =
  /^(non|sub|multi|anti|quasi|pseudo|semi|micro|nano|super|hyper|inter|intra|bio|geo|electro|thermo|photo|magneto|hydro|spectro|poly|mono|ultra|meta|pre|post|un|re|co)(\p{Ll}{5,})$/u;
/** The same without the short ones, behind which many misspelled words start as well. */
const SAFE_PREFIX =
  /^(?:non|sub|multi|anti|quasi|pseudo|semi|micro|nano|super|hyper|inter|intra|bio|geo|electro|thermo|photo|magneto|hydro|spectro|poly|mono|ultra|meta)/;

/** Whether one of Harper's marks makes sense in a paper. Spelling is judged elsewhere, because that takes the whole paper. */
function sensible(r: Raw, line: string): boolean {
  const text = line.slice(r.from, r.to);
  const before = line.slice(Math.max(0, r.from - 40), r.from);
  const after = line.slice(r.to, r.to + 40);
  if (/^Expand/.test(r.rule)) return false;
  switch (r.rule) {
    case 'MassNouns':
      return NEVER_MANY.test(text);
    case 'NounVerbConfusion':
      // "Temperature effects the result" is wrong, and "cutoff effects grow" is not.
      return !/^effects?$/i.test(text) || /^\s(?:the|a|an|this|these|our|its|their|all|both|each)\s/.test(after);
    case 'PhrasalVerbAsCompoundNoun':
      return /\b(?:to|we|they|can|could|must|will|would|should|may|not|and)\s$/i.test(before) && !/^cutoff$/i.test(text);
    case 'DiscourseMarkers':
      return (
        /^(?:However|Therefore|Moreover|Furthermore|Nevertheless|Consequently|Additionally|For example|For instance|In addition|In contrast|As a result|In conclusion)$/.test(
          text,
        ) && !/^\s(?:to|of|the|$)/.test(after)
      );
    case 'InflectedVerbAfterTo':
      return (
        /^\s/.test(after) &&
        !/\b(?:due|owing|according|related|compared|corresponding|up|close|leads?|led|similar|relative|attributed|contributions?|respect|equal|proportional|addition)\s$/i.test(
          before,
        )
      );
    case 'OneOfTheSingular':
      return !!r.fixes[0] && SINGULAR.has(r.fixes[0].toLowerCase());
    case 'ToTwoToo':
      return !/^to$/i.test(text);
    case 'AnA':
      // How a single letter or an abbreviation is said, nobody can tell from its letters.
      return (
        (/^an?$/.test(text) ? /(?:^|[\s(“])$/ : /(?:^|[.!?:]\s)$/).test(before) && !/^(?:\S|\s+(?:\p{L}(?![\p{L}])|[\p{Lu}\d]{2,}|[^\s]*[\d_^=]))/u.test(after)
      );
    case 'CapitalizePersonalPronouns':
      return /(?:^|[.!?,;]\s|\b(?:and|that|but|when|if|because|so|as|then)\s)$/i.test(before) && /^(?:['’]|\s\p{Ll}{2,})/u.test(after);
    case 'PronounVerbAgreement':
    case 'PronounInflectionBe':
      // The index i is not the person I.
      return !/(?:^|[^\p{L}])i\s$/u.test(before);
    case 'CommaFixes':
      // Only where words stand on both sides, or it is about a formula or a list of names.
      return /\p{L}{2,}\s*$/u.test(before) && /^\s*\p{L}{2,}/u.test(after);
    case 'RepeatedWords':
      return !/^(?:that that|had had|\p{L} \p{L})$/iu.test(text);
  }
  return true;
}
/** Harper writes for a chat window, and we for a proof: no exclamation marks, and quotes for what is quoted. */
const plainly = (s: string) =>
  s
    .replace(/`([^`]*)`/g, '“$1”')
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/!+/g, '.')
    .replace(/\*\*?/g, '')
    .trim();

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
/** The likeliest words first. People get the first letter right, and the number of a noun. */
const likely = (word: string, fixes: string[]) => {
  const far = (x: string) =>
    apart(word.toLowerCase(), x.toLowerCase()) +
    strange(word.toLowerCase(), x.toLowerCase()) / 10 +
    (x[0]?.toLowerCase() === word[0].toLowerCase() ? 0 : 1) +
    (/s$/.test(x) === /s$/.test(word) ? 0 : 0.5) -
    (OFTEN.has(x) ? 1 : 0);
  const sorted = [...fixes].sort((a, b) => far(a) - far(b));
  // A word that is much further off only makes the choice harder.
  return sorted.filter((x) => far(x) <= far(sorted[0]) + 1);
};

// ---------------------------------------------------------------- the desk
const EMPTY: Prose = { text: '', from: [], to: [], holes: [], cites: [], hard: new Uint8Array() };
interface Line {
  /** Where it starts in the prose. */
  at: number;
  text: string;
  cites: number[];
}
interface File {
  text: string;
  id: number;
  prose: Prose;
  lines: Line[];
  scan: Scan;
  /** Words that start with a capital inside a sentence, and all words that don't. */
  names: Set<string>;
  small: Set<string>;
  /** What was sent last, so that nothing is sent twice. */
  sent: string;
  done: boolean;
}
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
  private macroText = new Map<string, string>();
  private kept = new Map<string, Raw[]>();
  private unknown = new Map<string, boolean>();
  private open: string | null = null;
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
      scan: { uses: [], variants: [], told: [] },
      names: new Set(),
      small: new Set(),
      sent: was?.sent ?? '',
      done: false,
    };
  }

  private async start(url: string) {
    try {
      const linter = await this.load(url);
      await linter.setup();
      this.linter = linter;
      await this.speak(0);
      this.tell({ type: 'ready' });
    } catch (e) {
      this.linter = null;
      return this.tell({ type: 'failed', message: (e as Error)?.message ?? String(e) });
    }
    void this.run();
  }

  /** Sets the kind of English, and the rules, which go back to where they were with it. */
  private async speak(dialect: number) {
    await this.linter!.setDialect(dialect);
    const rules: LintConfig = await this.linter!.getDefaultLintConfig();
    for (const rule of OFF) if (rule in rules) rules[rule] = false;
    await this.linter!.setLintConfig(rules);
    this.dialect = dialect;
    this.kept.clear();
    this.unknown.clear();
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
      this.tell({ type: 'failed', message: (e as Error)?.message ?? String(e) });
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
          .map(([, f]) => f.prose.text.replaceAll(HOLE, ''))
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
          this.keep(line.text, await ask(this.linter!, line.text));
          this.asked++;
          for (const r of this.kept.get(line.text)!) if (r.kind === 'Spelling') await this.known(line.text.slice(r.from, r.to));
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
    for (const [path, f] of this.order()) this.send(path, f, this.marks(path, f, whole));
    this.tell({ type: 'progress', done: 1 });
  }

  /** Turns the files that are new into prose. */
  private read() {
    for (const [path, f] of this.files) {
      const mine = JSON.stringify(macrosIn([f.text]));
      if (this.macroText.get(path) === mine) continue;
      this.macroText.set(path, mine);
      this.macros = macrosIn([...this.files.values()].map((x) => x.text));
      for (const x of this.files.values()) x.prose = EMPTY;
    }
    for (const f of this.files.values()) {
      if (f.prose !== EMPTY) continue;
      f.prose = proseOf(f.text, this.macros);
      f.done = false;
      f.lines = [];
      let at = 0;
      let c = 0;
      for (const text of f.prose.text.split('\n')) {
        const cites: number[] = [];
        for (; c < f.prose.cites.length && f.prose.cites[c] <= at + text.length; c++) cites.push(f.prose.cites[c] - at);
        f.lines.push({ at, text, cites });
        at += text.length + 1;
      }
      f.scan = scan(f.text, f.prose);
      f.names = new Set();
      f.small = new Set();
      for (const m of f.prose.text.matchAll(/(?<![\p{L}\p{N}])\p{L}[\p{L}\p{M}’'-]*/gu)) {
        if (!/^\p{Lu}/u.test(m[0])) f.small.add(m[0]);
        else if (/[\p{L}\p{N},;)’]\s$/u.test(f.prose.text.slice(Math.max(0, m.index - 2), m.index))) f.names.add(m[0]);
      }
    }
  }

  private keep(line: string, marks: Raw[]) {
    if (this.kept.size >= KEPT) this.kept.delete(this.kept.keys().next().value!);
    this.kept.set(line, marks);
  }

  /** Whether a word that Harper doesn't know is one that it knows with something like "non" in front. */
  private async known(word: string): Promise<void> {
    const w = word.toLowerCase();
    if (this.unknown.has(w)) return;
    this.unknown.set(w, true);
    const m = PREFIX.exec(w);
    if (!m || !SAFE_PREFIX.test(w)) return;
    const rest = m[2];
    if (JARGON.has(rest) || !(await ask(this.linter!, rest)).some((r) => r.kind === 'Spelling')) this.unknown.set(w, false);
  }

  /** Whether a word that isn't in the dictionary is likely to be wrong. */
  private misspelled(word: string, line: string, at: number): boolean {
    const w = word.replace(/['’]s$/u, '');
    const low = w.toLowerCase();
    if (w.length < 3 || /[\d.]/.test(w) || !/\p{Ll}/u.test(w.replace(/s$/, '')) || /\p{Ll}\p{Lu}/u.test(w) || NOT_WORDS.test(w)) return false;
    // A letter from another alphabet, or a capital and an accent: a word from another language, or a name.
    if (/[^\p{Script=Latin}\p{P}]/u.test(w) || (/^\p{Lu}/u.test(w) && /[^A-Za-z'’-]/.test(w))) return false;
    if (JARGON.has(low) || JARGON.has(low.replace(/s$/, '')) || this.names.has(low) || this.unknown.get(low) === false) return false;
    if (this.options.language !== 'en-CA' && isVariant(w)) return false;
    // Without a language set, only the mix of "organise" and "organize" is worth a word, and another rule says it.
    if (!this.options.language && /i[sz](?:e|es|ed|er|ers|ing|ation|ations)$/.test(low)) {
      const twin = low.replace(/i([sz])(e|es|ed|er|ers|ing|ation|ations)$/, (_, c: string, end: string) => `i${c === 's' ? 'z' : 's'}${end}`);
      if (JARGON.has(twin) || this.twin(line, at, twin)) return false;
    }
    if (/^\p{Lu}/u.test(w)) {
      // A heading may have a capital on every word.
      const heading = !/[.!?:;,]["”’)]*\s*$/.test(line) && (line.match(/(?:^|\s)\p{Lu}/gu)?.length ?? 0) > 2;
      const inside = /[\p{L}\p{N},;)’]\s$/u.test(line.slice(0, at));
      if (inside && !heading) return false;
      if (!inside && [...this.files.values()].some((f) => f.names.has(w))) return false;
    }
    return true;
  }
  /** Whether Harper offers the word with the other ending. */
  private twin(line: string, at: number, twin: string): boolean {
    return !!this.kept.get(line)?.some((r) => r.kind === 'Spelling' && r.from === at && r.fixes.some((x) => x.toLowerCase() === twin));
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
    const all: (WritingMark & { theirs?: boolean })[] = [...(whole.files.get(path) ?? [])];
    for (const line of f.lines) {
      const at = (m: WritingMark, theirs = false) => all.push({ ...m, from: m.from + line.at, to: m.to + line.at, theirs });
      for (const m of lineMarks(line.text, line.cites, this.options)) at(m);
      const raw = this.kept.get(line.text) ?? [];
      for (const r of raw) {
        const word = line.text.slice(r.from, r.to);
        if (r.kind === 'Spelling' && r.rule === 'SpellCheck') {
          if (this.misspelled(word, line.text, r.from))
            at(
              {
                from: r.from,
                to: r.to,
                area: 'spelling',
                rule: 'Spelling',
                word,
                message: `“${word}” is not in the dictionary.`,
                fixes: likely(word, r.fixes),
                near: 1,
              },
              true,
            );
          continue;
        }
        if (sensible(r, line.text)) {
          const area = r.rule === 'AdjectiveDoubleDegree' ? 'grammar' : (AREAS[r.kind] ?? 'grammar');
          at(
            { from: r.from, to: r.to, area, rule: r.rule, message: plainly(r.message), fixes: r.fixes.slice(0, 3), ...(area === 'spelling' && { near: 1 }) },
            true,
          );
        }
      }
    }
    // Where two marks lie on the same words, the one that matters more stays, and ours before Harper's.
    all.sort((a, b) => RANK[a.area] - RANK[b.area] || Number(!!a.theirs) - Number(!!b.theirs) || a.from - b.from);
    const taken = new Set<number>();
    const out: PaperMark[] = [];
    for (const m of all) {
      if (!sound(prose, m.from, m.to, m.near ?? 2)) continue;
      // \Option{size}\index{size} says a word twice in the source, and the reader sees it once.
      if (m.rule === 'RepeatedWords' && !/\s/.test(f.text.slice(prose.from[m.from], prose.to[m.to - 1]))) continue;
      if (m.rule !== 'Long') {
        let free = true;
        for (let k = m.from; k < m.to && free; k++) free = !taken.has(k);
        if (!free) continue;
        for (let k = m.from; k < m.to; k++) taken.add(k);
      }
      out.push(this.placed(prose, m));
    }
    return out.sort((a, b) => a.from - b.from || a.to - b.to);
  }

  private placed(p: Prose, m: WritingMark): PaperMark {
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
