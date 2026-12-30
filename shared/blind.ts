import { parseBib, plain } from './bibtex.js';
import { partsOf } from './project.js';
import { codeOnly, stripComments, type Finding } from './submit.js';

/**
 * For journals where reviewers must not know the authors. It finds the places that usually give them away and makes
 * a copy without the ones that can be taken out safely. It can't find everything, and nothing here says that it does.
 */

/** A change to a file, as positions in its text. */
interface Cut {
  from: number;
  to: number;
  insert: string;
  what: 'author' | 'ack' | 'meta' | 'extra';
}

/** The end of a {group} or [option] that starts at `i`, or -1. */
function closing(s: string, i: number): number {
  const [open, close] = s[i] === '[' ? ['[', ']'] : ['{', '}'];
  let [depth, braces] = [0, 0];
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') j++;
    else if (open === '[' && c === '{') braces++;
    else if (open === '[' && c === '}') braces--;
    else if (c === open && !braces) depth++;
    else if (c === close && !braces && --depth === 0) return j + 1;
  }
  return -1;
}

/** Where the arguments after a command end, and the text of the ones in braces. Null when it has none. */
export function args(s: string, i: number, want = 1): { end: number; list: { from: number; to: number }[] } | null {
  const list: { from: number; to: number }[] = [];
  let end = i;
  while (list.length < want) {
    let j = end;
    while (/\s/.test(s[j] ?? '')) j++;
    if (s[j] !== '{' && !(s[j] === '[' && !list.length)) break;
    const to = closing(s, j);
    if (to < 0) return null;
    if (s[j] === '{') list.push({ from: j + 1, to: to - 1 });
    end = to;
  }
  return list.length ? { end, list } : null;
}

// ---------------------------------------------------------------- names
const PLACE =
  /\b(universi\w*|institut\w*|department|dept|school|college|faculty|laborator\w*|lab|cent(?:er|re)|research|hospital|academy|affiliation|address|email|street|road|inc|ltd|gmbh|corp\w*|company|usa|uk|china|germany|france|japan|india|italy|spain|canada)\b/i;
const NOBODY = /\banonym|^(?:author|name|first author|second author|firstname lastname)s?$|^under review/i;

/** Commands that name the authors: how many arguments they take, which of them hold names, and what stands there in the copy. */
const AUTHORS: Record<string, { n: number; names: number[]; put: string }> = Object.fromEntries(
  (
    [
      ['author', 1, [0], '\\author{Anonymous authors}'],
      // ICML
      ['icmlauthor', 2, [0], '\\icmlauthor{Anonymous authors}{anonymous}'],
      // Interspeech and ICASSP. The newer Interspeech gives the family name a group of its own.
      ['name', 1, [0], '\\name{Anonymous authors}'],
      ['twoauthors', 4, [0, 2], '\\twoauthors{Anonymous authors}{}{}{}'],
      // MDPI
      ['Author', 1, [0], '\\Author{Anonymous authors}'],
      ['AuthorNames', 1, [0], '\\AuthorNames{Anonymous authors}'],
      ['IEEEauthorblockN', 1, [0], '\\IEEEauthorblockN{Anonymous authors}'],
      ['aistatsauthor', 1, [0], '\\aistatsauthor{Anonymous authors}'],
      ['coltauthor', 1, [0], '\\coltauthor{Anonymous authors}'],
      ['addauthor', 3, [0], '\\addauthor{Anonymous authors}{}{1}'],
      ['authorinfo', 3, [0], '\\authorinfo{Anonymous authors}{}{}'],
      ['authors', 1, [0], '\\authors{Anonymous authors}'],
    ] as [string, number, number[], string][]
  ).map(([name, n, names, put]) => [name, { n, names, put }]),
);
const DEFINED = /\\(?:new|renew|provide)command\*?\s*\{?\s*$|\\(?:let|def)\s*$|\\let\\\w+\s*$/;

/** Commands without arguments that a paper made for itself. `\\name` is often the name of a method. */
function ownWords(texts: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const t of texts)
    for (const m of t.matchAll(/\\(?:(?:new|renew|provide)command\*?\s*\{?\s*\\([A-Za-z]+)\s*\}?(?!\s*\[)|def\s*\\([A-Za-z]+)\s*(?!#))\s*\{/g))
      out.add(m[1] ?? m[2]);
  return out;
}

/** Every place in a file that is there to name the authors, also where it names nobody. */
function authorBlocks(s: string, own: Set<string>): { from: number; to: number; put: string; texts: string[]; blank: boolean }[] {
  const out = [];
  const top = /\\maketitle\b|\\begin\s*\{abstract\}|\\section\b/.exec(s)?.index ?? s.length;
  for (const m of s.matchAll(/\\([A-Za-z]+)\b\*?/g)) {
    if (!Object.hasOwn(AUTHORS, m[1]) || own.has(m[1])) continue;
    const { n, names, put } = AUTHORS[m[1]];
    if (m[1] === 'name' && m.index > top) continue;
    if (DEFINED.test(s.slice(Math.max(0, m.index - 60), m.index))) continue;
    let a = args(s, m.index + m[0].length, n);
    if (!a) continue;
    const split = m[1] === 'name' && s[a.end] === '{';
    if (split) a = args(s, m.index + m[0].length, 2) ?? a;
    const list = a.list.map(({ from, to }) => s.slice(from, to));
    const texts = split ? [list.join(' ')] : names.flatMap((i) => list[i] ?? []);
    out.push({
      from: m.index,
      to: a.end,
      put: split ? '\\name{Anonymous}{authors}' : put,
      texts,
      blank: texts.every((t) => !t.trim() || NOBODY.test(t.trim())),
    });
  }
  return out;
}

const TITLES =
  /^(?:(?:(?:Prof|Dr|Priv|Doz|Dipl|Ing|Mag|Univ|habil|rer|nat|phil|med|h|c|em|Mr|Mrs|Ms|Mx)\.[\s-]*)|(?:Professor|Doctor|Prof|Dr|PD|Sir|Dame)\s+)+(?=\p{Lu})/u;

/** The people named in the author commands of a document. */
export function authorNames(src: string, own: Set<string> = ownWords([src])): string[] {
  const s = codeOnly(src);
  const out: string[] = [];
  for (let text of authorBlocks(s, own).flatMap((b) => b.texts)) {
    const blocks = [...text.matchAll(/\\IEEEauthorblockN\s*/g)].map((b) => args(text, b.index + b[0].length)?.list[0]).filter((x) => !!x);
    if (blocks.length) text = blocks.map((b) => text.slice(b.from, b.to)).join(' \\and ');
    text = dropCommands(
      text,
      /\\(?:thanks|footnote|footnotemark|inst|corref|fnref|orcid\w*|orcidlink|email|Email|ead|texttt|url|IEEEauthorrefmark|sthanks|addr|authormark|thanksref|cormark|fnmark|affil|textsuperscript|sup|href|IEEEmembership|vspace|hspace)\b\*?/g,
    )
      .replace(/\$[^$]*\$/g, ' ')
      .replace(/~/g, ' ');
    for (const person of text.split(/\\(?:and|AND|And)\b|\\qquad|\\quad/)) {
      // What follows a line break is where people work, unless the line names more people.
      person.split(/\\\\(?:\[[^\]]*\])?|\\newline\b/).forEach((line, i) => {
        for (const part of line.split(/,|;|\s(?:and|und|et|y|&|\\&)\s/)) {
          const name = plain(part.replace(/\\(?:bf|it|rm|sf|large|Large|small|textbf|textit|textrm|name|centering)\b/g, ''))
            .replace(/[*†‡§¶\d]+/g, ' ')
            .replace(/\s+/g, ' ')
            .replace(/^(?:and|&)\s+/, '')
            .trim()
            .replace(TITLES, '');
          if (!name || NOBODY.test(name) || PLACE.test(name) || /@/.test(name)) continue;
          const words = name.split(' ');
          const looks = /^\p{Lu}/u.test(name) && words.length <= 6 && (words.length > 1 || !i) && name.length > 2;
          if (looks && !(i && words.length > 4) && !out.includes(name) && !/^(?:Jr|Sr|II|III|PhD|MD)\.?$/.test(name)) out.push(name);
        }
      });
    }
  }
  return out;
}

/** Takes commands out together with what is in their braces. */
export function dropCommands(s: string, re: RegExp): string {
  let out = '';
  let at = 0;
  for (const m of s.matchAll(re)) {
    if (m.index < at) continue;
    out += s.slice(at, m.index);
    at = args(s, m.index + m[0].length)?.end ?? m.index + m[0].length;
  }
  return out + s.slice(at);
}

const PARTICLE = /^(?:de|van|der|den|von|zu|da|do|dos|del|della|di|la|le|el|al|bin|ibn|ter|ten)$/i;
/** The family name, with the small words that belong to it left aside. */
function surname(name: string): string | null {
  const words = name
    .replace(/\b(?:Jr|Sr|II|III)\.?$/, '')
    .trim()
    .split(' ');
  const last = words[words.length - 1];
  return /collaboration/i.test(name) || last.length < 3 || PARTICLE.test(last) ? null : last;
}

/** Words that say what a place is and not which one. */
const GENERAL =
  /^(?:the|of|for|and|de|di|du|des|der|die|das|für|la|le|zu|at|in|department|dept|departamento|abteilung|fachbereich|faculty|fakultät|faculté|school|college|division|group|chair|lehrstuhl|cent(?:er|re)|centro|laborator\w*|lab|labs|institut\w*|universi\w*|hochschule|technische|technical|academy|research|science|sciences|scientific|computing|computer|informatik|informatics|physics|physik|mathematics|mathematik|chemistry|biology|medicine|medical|engineering|technology|applied|theoretical|experimental|interdisciplinary|data|national|state|federal|hospital|clinic|street|road|avenue|author|authors|usa|uk|phd|gmbh|inc|ltd|llc|corp|company|corporation|germany|deutschland|france|italy|spain|england|scotland|china|japan|india|canada|austria|switzerland|schweiz|netherlands|belgium|sweden|norway|denmark|finland|poland|australia|brazil|mexico|korea|israel|russia|turkey|portugal|greece|ireland|singapore|united|states|kingdom|north|south|east|west|new)$/i;
const CAPITAL = String.raw`\p{Lu}[\p{L}'’-]+`;
const KIND = String.raw`(?:University|Universit(?:ät|aet|é|à|y|eit|et|etet|at|as)|Universi(?:dad|dade|teit|tet|tetet)|Institute|Institut|Instituto|College|Hochschule|Polytechnic|Laborator(?:y|ies)|Observatory|Hospital)`;

/** What stands in the author block about where the authors work, down to the words that name one place: "Heidelberg", "New Mexico", "CERN". */
export function workplaces(src: string, names: string[]): string[] {
  const s = codeOnly(src);
  const lines: string[] = [];
  const own =
    /\\(?:author|affil|affiliation|institution|institute|address|altaffiliation|curraddr|presentaddress|IEEEauthorblockA|icmlaffiliation|addinstitution|aistatsaddress)\b\*?/g;
  for (const m of s.matchAll(own)) {
    const a = args(s, m.index + m[0].length, /icml/.test(m[0]) ? 2 : 1);
    if (!a) continue;
    // Each line, each part between commas and each inner command stands for itself.
    const { from, to } = a.list.at(-1)!;
    const text = s.slice(from, to).replace(/\\(?:thanks|email|ead|texttt|url|href|orcid\w*)\b\*?\s*\{[^{}]*\}/g, '\n');
    lines.push(
      ...text
        .split(/\\\\(?:\[[^\]]*\])?|\\(?:and|And|AND|newline|quad|qquad|institution|city|IEEEauthorblock[AN]|inst|affiliation)\b|[,;\n]/)
        .map((x) => plain(x)),
    );
  }
  const person = new Set(names.flatMap((n) => [n, ...n.split(' ')]));
  const out = new Set<string>();
  const add = (words: string) => {
    const list = words.trim().split(/\s+/);
    while (list.length && GENERAL.test(list[0]) && !/^(?:new|north|south|east|west)$/i.test(list[0])) list.shift();
    while (list.length && GENERAL.test(list.at(-1)!) && !/^New$/.test(list.at(-2) ?? '')) list.pop();
    const name = list.join(' ');
    if (name.length > 2 && !GENERAL.test(name) && !person.has(name) && (/^New /.test(name) || !list.every((w) => GENERAL.test(w)))) out.add(name);
  };
  const before = new RegExp(String.raw`((?:${CAPITAL}\s+){1,3})${KIND}(?!\p{L})`, 'gu');
  const after = new RegExp(String.raw`${KIND}\s+(?:(?:of|de|di|du|der|zu|at|in|do|da)\s+)?(${CAPITAL}(?:\s+${CAPITAL})?)`, 'gu');
  for (const line of lines) {
    for (const re of [before, after]) for (const m of line.matchAll(re)) add(m[1]);
    // CERN, ETH and the like, and the town behind a postal code.
    for (const m of line.matchAll(/(?<![\p{L}\d])[A-Z]{3,6}(?![\p{L}\d])/gu)) add(m[0]);
    const town = new RegExp(String.raw`^\s*(?:[A-Z]{1,2}-)?\d{4,6}\s+(${CAPITAL})`, 'u').exec(line);
    if (town) add(town[1]);
  }
  return [...out];
}

/** First names that are ordinary words too. They only count in front of a colon, as in "Mark: check this". */
const ORDINARY =
  /^(?:will|may|mark|april|june|august|grace|hope|faith|rose|art|bill|frank|grant|rich|summer|dawn|joy|chase|drew|max|min|van|sky|amber|crystal|ray|gene|miles|norm|rob|sue|pat|jack|christian|page|dean|earl|victor|sun|bin|long|song|yang|fan|an|can|see|so|in|he|we|the|law|chance|reed|penny|ivy|lily|iris|violet|holly|heath|cliff|dale|glen|lane|wade)$/i;

// ---------------------------------------------------------------- what goes
/** Commands that say who the authors are or where they work. The number is how many arguments they take. */
const EXTRA: Record<string, number> = Object.fromEntries(
  (
    'affil affiliation address email ead thanks orcid homepage altaffiliation altaffilmark institute institution authorrunning shortauthors shortauthor ' +
    'cortext corref fntext collaboration authornote authoremail emailAdd correspondingauthor presentaddress curraddr urladdr preprint ' +
    'IEEEspecialpapernotice emailauthor contrib corres AuthorCitation aistatsaddress IEEEauthorblockA'
  )
    .split(' ')
    .map((c) => [c, 1]),
);

/** The same for commands that a class can't do without. */
const EXTRA_PUT: Record<string, { n: number; put: string }> = {
  icmlaffiliation: { n: 2, put: '\\icmlaffiliation{anonymous}{Anonymous}' },
  icmlcorrespondingauthor: { n: 2, put: '\\icmlcorrespondingauthor{Anonymous}{anonymous@example.com}' },
  addinstitution: { n: 1, put: '\\addinstitution{Anonymous}' },
};

const ACK = String.raw`acknowledg(?:e?ments?|ing)|funding(?: information| statement)?|financial support|author(?:s|'s|s')? contributions?|credit author(?:ship)? contribution statement|about the authors?|author information|biograph(?:y|ies)`;
const HEAD = new RegExp(
  String.raw`\\(chapter|section|subsection|subsubsection|paragraph|subparagraph|bmhead)\*?\s{0,40}(?:\[[^\]]*\])?\{\s{0,40}(?:[\d.]+\s+)?(?:${ACK})\s{0,40}[.:]?\s{0,40}\}`,
  'gi',
);
/** A bold or slanted word at the start of a paragraph, as in short letters. */
const RUN_IN = new RegExp(
  String.raw`(?:\\noindent\s{0,40})?(?:\\(?:textbf|textit|emph|textsc)\{\s{0,40}(?:${ACK})\s{0,40}[.:]?(?:---?)?\s{0,40}\}|\{\\(?:bf|it|em|sc|bfseries|itshape|scshape)\s{0,40}(?:${ACK})\s{0,40}[.:]?\s{0,40}\})`,
  'gi',
);
const LEVEL = ['chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'];
const ACK_FILE = /(?:^|\/)(?:acknowledg\w*|acks?|thanks|funding|biograph\w*|bios?)(?:\.tex)?$/i;
const STOP = String.raw`\\(?:bibliography|bibliographystyle|printbibliography|appendix|backmatter|clearpage|newpage|balance)\b|\\begin\{(?:thebibliography|appendix|appendices|figure|table|references)\*?\}|\\end\{(?:document|appendices)\}|\\(?:input|include|subfile)\s*\{(?![^}]*(?:ack|thank|fund|bio)[^}]*\})`;

/** Everything in one file that can go. `s` is its text with comments and verbatim passages blanked. */
function cuts(s: string, acm: boolean, own: Set<string>): Cut[] {
  const out: Cut[] = [];
  /** A line that held nothing else goes too. */
  const whole = (from: number, to: number): [number, number] => {
    const before = s.lastIndexOf('\n', from - 1) + 1;
    const next = s.indexOf('\n', to);
    const after = next < 0 ? s.length : next + 1;
    return !s.slice(before, from).trim() && !s.slice(to, after).trim() ? [before, after] : [from, to];
  };
  const drop = (from: number, to: number, what: Cut['what']) => {
    const [a, b] = whole(from, to);
    out.push({ from: a, to: b, insert: '', what });
  };

  const done = new Set<string>();
  /** The first one stands for all of them, in what the class prints. */
  const instead = (from: number, to: number, put: string, what: Cut['what'], extra = '') => {
    if (done.has(put)) return drop(from, to, what);
    done.add(put);
    out.push({ from, to, insert: put + extra, what });
  };
  for (const b of authorBlocks(s, own))
    if (!b.blank) instead(b.from, b.to, b.put, 'author', acm ? '\n\\affiliation{\\institution{Anonymous}\\country{Anonymous}}' : '');
  for (const m of s.matchAll(/\\([A-Za-z]+)\b\*?/g)) {
    if (m[1] === 'markboth') {
      const a = args(s, m.index + m[0].length, 2);
      if (a?.list.length === 2 && s.slice(a.list[0].from, a.end).trim() !== '}{}')
        out.push({ from: m.index, to: a.end, insert: '\\markboth{}{}', what: 'extra' });
      continue;
    }
    if (own.has(m[1]) || DEFINED.test(s.slice(Math.max(0, m.index - 60), m.index))) continue;
    if (Object.hasOwn(EXTRA_PUT, m[1])) {
      const { n, put } = EXTRA_PUT[m[1]];
      const a = args(s, m.index + m[0].length, n);
      if (a && !/\banonym/i.test(s.slice(a.list.at(-1)!.from - 1, a.end) + s.slice(a.list[0].from, a.list[0].to))) instead(m.index, a.end, put, 'extra');
      continue;
    }
    if (!Object.hasOwn(EXTRA, m[1])) continue;
    const a = args(s, m.index + m[0].length, EXTRA[m[1]]);
    if (a && s.slice(a.list[0].from, a.list[0].to).trim()) drop(m.index, a.end, 'extra');
  }

  // MDPI keeps the ORCID of each author in a command.
  for (const m of s.matchAll(/(\\newcommand\*?\{\\orcidauthor[A-Z]\}\{)(?!0{4}-0{4})([^{}]+)\}/g))
    out.push({ from: m.index + m[1].length, to: m.index + m[0].length - 1, insert: '0000-0000-0000-0000', what: 'extra' });

  // ---------------- what the PDF says about itself
  for (const m of s.matchAll(/\bpdfauthor\s*=\s*/g)) {
    const at = m.index + m[0].length;
    const to = s[at] === '{' ? closing(s, at) : at + (/^[^,}\]\n]*/.exec(s.slice(at))?.[0].length ?? 0);
    if (to > at && s.slice(at, to).replace(/[{}\s]/g, '')) out.push({ from: at, to, insert: '{}', what: 'meta' });
  }
  for (const m of s.matchAll(/\\pdfinfo\s*\{/g)) {
    const end = closing(s, m.index + m[0].length - 1);
    const a = /\/Author\s*\(((?:\\.|[^\\)])*)\)/.exec(s.slice(m.index, end < 0 ? undefined : end));
    if (a?.[1].trim()) {
      const from = m.index + a.index + a[0].indexOf('(') + 1;
      out.push({ from, to: from + a[1].length, insert: '', what: 'meta' });
    }
  }

  // ---------------- acknowledgements
  const until = (from: number, stop: string) => {
    const m = new RegExp(stop, 'g');
    m.lastIndex = from;
    return m.exec(s)?.index ?? s.length;
  };
  for (const m of s.matchAll(/\\begin\{(acknowledge?ments?|acks?|funding|IEEEbiography(?:nophoto)?)(\*?)\}/gi)) {
    const end = s.indexOf(`\\end{${m[1]}${m[2]}}`, m.index);
    if (end > 0) drop(m.index, end + m[1].length + m[2].length + 6, 'ack');
  }
  for (const m of s.matchAll(HEAD)) {
    const level = m[1] === 'bmhead' ? LEVEL : LEVEL.slice(0, LEVEL.indexOf(m[1].toLowerCase()) + 1);
    out.push({ from: m.index, to: until(m.index + m[0].length, String.raw`\\(?:part|bmhead|${level.join('|')})\b|${STOP}`), insert: '', what: 'ack' });
  }
  for (const m of s.matchAll(RUN_IN))
    out.push({ from: m.index, to: until(m.index + m[0].length, String.raw`\n[ \t]*\n|\\(?:part|${LEVEL.join('|')})\b|${STOP}`), insert: '', what: 'ack' });
  for (const m of s.matchAll(/(?<![{\w])\\(?:acknowledge?ments?|ack|(funding|authorcontributions))\b(?!\s*\}|@)/gi)) {
    if (DEFINED.test(s.slice(Math.max(0, m.index - 60), m.index))) continue;
    const at = m.index + m[0].length;
    const a = /^\s*\{/.test(s.slice(at, at + 20)) ? args(s, at) : null;
    if (a) drop(m.index, a.end, 'ack');
    else if (!m[1]) out.push({ from: m.index, to: until(at, String.raw`\\(?:part|${LEVEL.join('|')})\b|${STOP}`), insert: '', what: 'ack' });
  }
  for (const m of s.matchAll(/\\(?:input|include|subfile)\s*\{([^}]+)\}/g)) if (ACK_FILE.test(m[1].trim())) drop(m.index, m.index + m[0].length, 'ack');

  // What lies inside something that already goes needs no change of its own.
  out.sort((a, b) => a.from - b.from || b.to - a.to);
  const kept: Cut[] = [];
  for (const c of out) if (!kept.length || c.from >= kept[kept.length - 1].to) kept.push(c);
  return kept;
}

const apply = (text: string, list: Cut[]) => {
  let out = '';
  let at = 0;
  for (const c of list) {
    out += text.slice(at, c.from) + c.insert;
    at = c.to;
  }
  return out + text.slice(at);
};
/** Answers on which line a position is, for many positions in one text. */
function liner(s: string): (i: number) => number {
  const ends: number[] = [];
  for (let i = s.indexOf('\n'); i >= 0; i = s.indexOf('\n', i + 1)) ends.push(i);
  return (at) => {
    let [low, high] = [0, ends.length];
    while (low < high) {
      const mid = (low + high) >> 1;
      if (ends[mid] < at) low = mid + 1;
      else high = mid;
    }
    return low + 1;
  };
}
const isTex = (p: string) => /\.(tex|ltx)$/i.test(p);

/** What programs for references write for themselves. No style prints it. */
const PRIVATE =
  /^(?:file|annote|annotation|owner|timestamp|groups|local-url|pdf|bdsk-.*|date-(?:added|modified)|creationdate|modificationdate|comment|review|__markedentry|username)$/;
function blindBib(text: string): { text: string; gone: string[] } {
  const gone = new Set<string>();
  const list: { from: number; to: number }[] = [];
  for (const e of parseBib(text))
    for (const [name, { from, to }] of Object.entries(e.spans)) {
      if (!PRIVATE.test(name)) continue;
      gone.add(name);
      const near = Math.max(0, from - 300);
      let before = near + text.slice(near, from).search(/[A-Za-z][\w:.+-]*\s*=\s*$/);
      while (text[before - 1] === ' ' || text[before - 1] === '\t') before--;
      const after = to + /^\s*,?[ \t]*\r?\n?/.exec(text.slice(to, to + 300))![0].length;
      list.push({ from: before, to: after });
    }
  // JabRef keeps the folders of the files and the names of the groups in comments.
  for (const m of text.matchAll(/@comment\s*(?=\{)/gi)) {
    const to = closing(text, m.index + m[0].length);
    if (to < 0 || list.some((c) => m.index < c.to && to > c.from)) continue;
    gone.add('comments');
    list.push({ from: m.index, to });
  }
  list.sort((a, b) => a.from - b.from);
  let out = '';
  let at = 0;
  for (const c of list) {
    if (c.from < at) continue;
    out += text.slice(at, c.from);
    at = c.to;
  }
  return { text: out + text.slice(at), gone: [...gone] };
}
/** The list that Biber makes repeats some of it. */
export const blindBbl = (text: string) =>
  text
    .replace(/^[ \t]*\\verb\{file\}\r?\n(?:[ \t]*\\verb [^\n]*\n)*[ \t]*\\endverb\r?\n/gm, '')
    .replace(/^[ \t]*\\field\{(?:annotation|annote)\}.*\r?\n/gm, '');

/** The text files of a copy without the authors, what to leave out of it, and a list of what was changed. */
export function blindCopy(files: Map<string, string>, mainFile: string, used: string[]): { files: Map<string, string>; drop: string[]; changes: string[] } {
  const out = new Map(files);
  const changes: string[] = [];
  let comments = 0;
  const acm = /\\documentclass\s*(?:\[[^\]]*\])?\s*\{acmart\}/.test(files.get(mainFile) ?? '');
  const own = ownWords([...files].flatMap(([p, t]) => (/\.(tex|ltx|sty)$/i.test(p) && used.includes(p) ? [codeOnly(t)] : [])));
  for (const [path, text] of files) {
    if (used.includes(path) && /\.bib$/i.test(path)) {
      const { text: next, gone } = blindBib(text);
      if (gone.length) changes.push(`${path}: took out ${gone.join(', ')}, which can hold your folders and notes`);
      out.set(path, next);
    }
    if (!used.includes(path) || !/\.(tex|ltx|sty|cls)$/i.test(path)) continue;
    const mask = codeOnly(text);
    // A style file defines these commands, so only what it tells the PDF is about this paper.
    const list = cuts(mask, acm, own).filter((c) => isTex(path) || c.what === 'meta');
    const cut = apply(text, list);
    const plainText = isTex(path) ? stripComments(cut) : cut;
    if (isTex(path) && plainText !== cut) comments++;
    const lineOf = liner(text);
    const lines = (what: Cut['what'][]) =>
      list
        .filter((c) => what.includes(c.what))
        .map((c) => {
          const [a, b] = [lineOf(c.from), lineOf(c.from + text.slice(c.from, c.to).trimEnd().length)];
          return a === b ? `line ${a}` : `lines ${a} to ${b}`;
        })
        .join(', ');
    const say = (what: Cut['what'][], how: string) => lines(what) && changes.push(`${path}: ${how}, ${lines(what)}`);
    say(['author'], 'the author block now reads “Anonymous authors”');
    say(['extra'], 'took out addresses, thanks and running heads');
    say(['ack'], 'took out acknowledgements, funding and author notes');
    say(['meta'], 'the PDF no longer names an author');
    out.set(path, plainText);
  }
  if (comments) changes.push(`Took the comments out of ${comments} file${comments === 1 ? '' : 's'}`);
  // The portraits in a list of authors go with the list.
  const shown = (from: Map<string, string>) =>
    [...from]
      .filter(([p]) => isTex(p))
      .flatMap(([, t]) => [...codeOnly(t).matchAll(/\\includegraphics\*?\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}/g)].map((m) => m[1].trim()));
  const [had, has] = [shown(files), shown(out)];
  const uses = (list: string[], p: string) =>
    list.some((x) => p === x || p.endsWith(`/${x}`) || p.replace(/\.\w+$/, '') === x || p.replace(/\.\w+$/, '').endsWith(`/${x}`));
  const portraits = used.filter((p) => !files.has(p) && uses(had, p) && !uses(has, p));
  const before = partsOf(mainFile, (p) => files.get(p) ?? null);
  const now = partsOf(mainFile, (p) => out.get(p) ?? null);
  const drop = [...[...before].filter((p) => !now.has(p)), ...portraits];
  for (const p of drop) {
    out.delete(p);
    changes.push(`Left out ${p}, which nothing uses any more`);
  }
  return { files: out, drop, changes };
}

// ---------------------------------------------------------------- what is found
const WORK = String.raw`(?:\w+\s+)?(?:works?|papers?|stud(?:y|ies)|articles?|publications?|manuscripts?|results?|reports?|thesis|dissertation|preprints?)`;
/** The rest of a sentence. The full stop of an abbreviation does not end it. */
const NEAR = String.raw`(?:[^.\n]|\b(?:Refs?|Eqs?|Figs?|Secs?|al|e\.g|i\.e)\.)`;
const OWN = new RegExp(
  [
    String.raw`\b(?:our|my)\s+(?:own\s+)?(?:previous|earlier|prior|recent|past|former|last|companion|preliminary|previously published)\s+${WORK}\b`,
    // These need a citation close by, or they are about this very paper.
    String.raw`\b(?:we|I)\s+(?:have\s+)?(?:previously|already|recently|earlier|first)\s+(?:showed|shown|demonstrated|introduced|proposed|presented|reported|described|developed|proved|published|found|studied)\b${NEAR}{0,60}?(?:\\\w*cite\w*|\[\d)`,
    String.raw`\b(?:we|I)\s+(?:have\s+)?(?:showed|shown|demonstrated|introduced|proposed|presented|reported|described|developed|proved|published|found|studied)\b(?:\s+[\w-]+){0,3}?\s+in[\s~]+(?:Refs?\.[\s~]*)?(?:\\\w*cite\w*|\[\d)`,
    String.raw`\bour\s+(?:group|lab|laboratory|team)\s+(?:has\s+|have\s+)?\w+ed?\b${NEAR}{0,80}?(?:\\\w*cite\w*|\[\d)`,
    String.raw`\bour\s+(?:group|lab|laboratory|team)\s+(?:has|have)\s+shown\b${NEAR}{0,80}?(?:\\\w*cite\w*|\[\d)`,
  ].join('|'),
  'gi',
);
const GRANT = new RegExp(
  [
    String.raw`\b(?:[Gg]rants?|[Aa]wards?|[Cc]ontracts?|[Pp]rojects?|[Ff]ellowships?|[Aa]greements?|[Ff]unding)(?:[\s~]+[Aa]greement)?[\s~]*(?:[Nn]umbers?|[Nn]os?\.?|[Nn]r\.?|\\#|IDs?)?[\s~:]*(?:[A-Z]+[-/])*(?=[A-Z\d./-]*\d{3})(?!(?:19|20)\d\d\b)[A-Z\d][A-Z\d./-]{4,}`,
    String.raw`\bDE-(?:SC|AC|FG|NA|EE)[\w-]{5,}`,
    String.raw`\b[A-Z]{3,4}-\d{7}\b`,
    String.raw`\b[RUKPF]\d{2}[ ~-]?[A-Z]{2}\d{6}\b`,
    String.raw`\bEP/[A-Z]\d{6}/\d\b`,
    String.raw`\b(?:SFB|TRR|GRK)[ ~-]?\d{3,4}\b`,
  ].join('|'),
  'g',
);
const HOSTS =
  /^(?:github\.com|gitlab\.[\w.]+|bitbucket\.org|codeberg\.org|sites\.google\.com|(?:www\.)?linkedin\.com|orcid\.org|(?:www\.)?researchgate\.net|scholar\.google\.[\w.]+|huggingface\.co|osf\.io|zenodo\.org|(?:www\.)?(?:twitter|x)\.com|(?:www\.)?dropbox\.com|drive\.google\.com)$/i;
const personal = (address: string) => {
  try {
    const u = new URL(address);
    return HOSTS.test(u.hostname) || /\.(?:github|gitlab)\.io$/i.test(u.hostname) || /\/(?:~|%7e|people\/|staff\/|home\/|users?\/)/i.test(u.pathname);
  } catch {
    return false;
  }
};

/** A text in paragraphs, and long ones in parts, so that no search has to look back over more than a page. */
function* windows(s: string): Generator<{ from: number; piece: string }> {
  const most = 1500;
  let from = 0;
  while (from < s.length) {
    const blank = s.slice(from, from + most + 1).search(/\n[ \t]*\n/);
    let to = blank > 0 ? from + blank : Math.min(s.length, from + most);
    // A word is not cut in two, unless it is longer than any word.
    if (blank <= 0 && to < s.length) to = Math.max(s.lastIndexOf(' ', to), s.lastIndexOf('\n', to), from + most / 2) + 1;
    const piece = s.slice(from, to);
    if (piece.trim()) yield { from, piece };
    from = Math.max(to, from + 1);
  }
}

export interface BlindReport {
  names: string[];
  findings: Finding[];
  /** What the anonymous copy does differently. */
  changes: string[];
}

export interface BlindInput {
  mainFile: string;
  /** `authors` are the names a picture carries inside. */
  files: { path: string; text?: string; authors?: string[] }[];
  used: string[];
}

export function checkBlind(input: BlindInput): BlindReport {
  const texts = new Map(input.files.filter((f) => f.text !== undefined).map((f) => [f.path, f.text!]));
  const tex = [...texts].filter(([p]) => isTex(p) && input.used.includes(p));
  const own = ownWords([...texts].flatMap(([p, t]) => (/\.(tex|ltx|sty)$/i.test(p) && input.used.includes(p) ? [codeOnly(t)] : [])));
  const names = [...new Set(tex.flatMap(([, t]) => authorNames(t, own)))];
  const surnames = [...new Set(names.map(surname).filter((s) => s !== null))];
  const { changes } = blindCopy(texts, input.mainFile, input.used);
  const findings: Finding[] = [];
  type Hit = { file: string; line: number; text: string };
  const found: Record<'author' | 'ack' | 'meta' | 'extra' | 'own' | 'grant' | 'link' | 'mail' | 'name' | 'first' | 'place' | 'comment', Hit[]> = {
    author: [],
    ack: [],
    meta: [],
    extra: [],
    own: [],
    grant: [],
    link: [],
    mail: [],
    name: [],
    first: [],
    place: [],
    comment: [],
  };
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // \b knows only plain letters, so names with accents need their own idea of where a word ends.
  const wordsOf = (list: string[]) => (list.length ? new RegExp(`(?<![\\p{L}\\d])(?:${list.map(esc).join('|')})(?![\\p{L}\\d])`, 'gu') : null);
  const anyName = wordsOf(surnames);
  // Notes between co-authors use first names.
  const anyWord = wordsOf([...new Set(names.flatMap((x) => x.split(/[ .]+/)))].filter((w) => w.length > 2 && !PARTICLE.test(w)));
  // Co-authors call each other by the first name, in notes that may still be printed.
  const firsts = [...new Set(names.map((x) => x.split(' ')[0]).filter((w) => w.length > 2 && !w.includes('.') && !surnames.includes(w)))];
  const family = `(?!\\s+(?:\\p{Lu}\\.\\s*)*(?:${surnames.map(esc).join('|') || '$^'})(?!\\p{L}))`;
  const calls = firsts.map((w) => (ORDINARY.test(w) ? `${esc(w)}(?=\\s*:)` : esc(w) + family));
  const anyFirst = calls.length ? new RegExp(`(?<![\\p{L}\\d])(?:${calls.join('|')})(?![\\p{L}\\d])`, 'gu') : null;
  const places = [...new Set(tex.flatMap(([, t]) => workplaces(t, names)))];
  const anyPlace = wordsOf(places);
  for (const [file, text] of tex) {
    const mask = codeOnly(text);
    const lineOf = liner(text);
    const list = cuts(mask, false, own);
    for (const c of list) found[c.what].push({ file, line: lineOf(c.from + (/^\s*/.exec(text.slice(c.from))?.[0].length ?? 0)), text: '' });
    // Only what the copy would still hold counts from here on.
    const left = apply(
      mask,
      list.map((c) => ({ ...c, insert: mask.slice(c.from, c.to).replace(/[^\n]/g, ' ') })),
    );
    const look = (kind: keyof typeof found, re: RegExp, keep: (hit: string) => boolean = () => true, where = left) => {
      const at = where === left ? lineOf : liner(where);
      for (const { from, piece } of windows(where))
        for (const m of piece.matchAll(re)) if (keep(m[0])) found[kind].push({ file, line: at(from + m.index), text: m[0].replace(/\s+/g, ' ').trim() });
    };
    look('own', OWN);
    look('grant', GRANT);
    look('link', /\bhttps?:\/\/[^\s{}<>"\\]+/g, personal);
    look('mail', /[\w.+-]+@[\w-]+\.[\w.-]*\w/g);
    const prose = plainAccents(left.replace(/\\\w*cite\w*\*?\s*(?:\[[^\]]*\]\s*)*\{[^}]*\}/g, (x) => x.replace(/[^\n]/g, ' ')));
    if (anyFirst) look('first', anyFirst, undefined, prose);
    if (anyPlace) look('place', anyPlace, undefined, prose);
    if (anyName) {
      look('name', anyName, undefined, prose);
      for (const [i, line] of text.split('\n').entries()) {
        const at = /(?:^|[^\\])%(.*)$/.exec(line)?.[1];
        if (at && anyWord && plainAccents(at).search(anyWord) >= 0) found.comment.push({ file, line: i + 1, text: at.trim() });
      }
    }
  }
  const add = (level: Finding['level'], title: string, detail: string, hits: Hit[], more: Partial<Finding> = {}) =>
    findings.push({ level, title, detail, places: hits.map(({ file, line }) => ({ file, line })), ...more });
  const each = (hits: Hit[]) => [...new Set(hits.map((h) => h.text))].slice(0, 6);
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

  if (found.author.length)
    add(
      'problem',
      'The author block says who you are',
      names.length ? `It names ${names.slice(0, 8).join(', ')}${names.length > 8 ? ' and others' : ''}.` : 'It is not empty.',
      found.author,
      { handled: true },
    );
  else if (tex.some(([, t]) => authorBlocks(codeOnly(t), own).length)) findings.push({ level: 'ok', title: 'The author block names nobody', detail: '' });
  else {
    const main = codeOnly(texts.get(input.mainFile) ?? '');
    const at = [main.search(/\\maketitle\b|\\begin\s*\{titlepage\}/), main.indexOf('\\begin{document}'), 0].find((i) => i >= 0);
    add(
      'advice',
      'No author block was found',
      'This check does not know how this paper names its authors. Look at the first page yourself, and at the text that makes it.',
      [{ file: input.mainFile, line: main.slice(0, at).split('\n').length, text: '' }],
    );
  }
  if (found.extra.length)
    add('problem', 'Addresses, thanks or running heads name you', 'Commands such as \\thanks, \\email and \\affiliation are filled in.', found.extra, {
      handled: true,
    });
  if (found.ack.length) add('problem', 'There are acknowledgements or author notes', 'People and funders in them point to you.', found.ack, { handled: true });
  if (found.meta.length) add('problem', 'The PDF carries the name of an author', 'It shows in the properties of the file.', found.meta, { handled: true });
  if (found.comment.length)
    add('advice', `${n(found.comment.length, 'comment names', 'comments name')} an author`, 'Reviewers who get the source can read comments.', found.comment, {
      handled: true,
    });

  if (found.own.length)
    add(
      'advice',
      `${n(found.own.length, 'sentence points', 'sentences point')} to your own earlier work`,
      'Write about it as if others had done it: “Smith et al. show” in place of “we showed”.',
      found.own,
      { names: each(found.own) },
    );
  if (found.link.length)
    add(
      'problem',
      `${n(found.link.length, 'link leads', 'links lead')} to a person or a repository`,
      'Leave out the ones that are yours, or put an anonymous copy there until the paper is accepted.',
      found.link,
      { names: each(found.link) },
    );
  if (found.mail.length)
    add('problem', `${n(found.mail.length, 'e-mail address', 'e-mail addresses')} in the text`, 'Take them out.', found.mail, { names: each(found.mail) });
  if (found.grant.length)
    add(
      'problem',
      `${n(found.grant.length, 'grant number', 'grant numbers')} in the text`,
      'Anyone can look up who holds a grant. Leave it out until the paper is accepted.',
      found.grant,
      { names: each(found.grant) },
    );
  if (found.name.length)
    add(
      'advice',
      `${n(found.name.length, "place has an author's name", "places have an author's name")} in the text`,
      'This is fine where you write about published work as someone else would.',
      found.name,
      { names: each(found.name) },
    );

  if (found.first.length)
    add(
      'problem',
      `${n(found.first.length, "place has a co-author's first name", "places have a co-author's first name")} in the text`,
      'Most of these are notes to each other. Look at them, and take the note or the name out.',
      found.first,
      { names: each(found.first) },
    );
  if (found.place.length)
    add(
      'advice',
      `${n(found.place.length, 'place names', 'places name')} where you work`,
      'The words come from your author block. In the text and in captions, write “our cluster” or “a university” until the paper is accepted.',
      found.place,
      { names: each(found.place) },
    );

  const low = surnames.map((x) => fold(x));
  const odd = input.used.filter((p) => p.split(/[^\p{L}]+/u).some((w) => low.some((x) => fold(w) === x || (x.length > 4 && fold(w).includes(x)))));
  if (odd.length)
    add(
      'problem',
      `${n(odd.length, 'file name holds', 'file names hold')} an author's name`,
      'Rename them in the file list, and in the lines that load them.',
      [],
      { names: odd },
    );
  const signed = input.files.filter((f) => input.used.includes(f.path) && f.authors?.length);
  if (signed.length)
    add(
      'advice',
      `${n(signed.length, 'picture carries', 'pictures carry')} a name inside`,
      `Found ${[...new Set(signed.flatMap((f) => f.authors!))].slice(0, 5).join(', ')}.`,
      [],
      {
        names: signed.map((f) => f.path),
        handled: true,
      },
    );
  const all = [...changes, ...signed.map((f) => `${f.path}: blanked the author inside the picture`)];
  const order = { problem: 0, advice: 1, ok: 2 };
  // What the copy can't do is what the person has to look at.
  findings.sort((a, b) => Number(!!a.handled) - Number(!!b.handled) || order[a.level] - order[b.level]);
  return { names, findings, changes: all };
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** Accents written as commands, turned into letters where that keeps every position before them on its line. */
const plainAccents = (s: string) =>
  s.includes('\\')
    ? s.replace(/\{?\\(["'`^~=.uvHcrk])[ \t]*\{?\\?([A-Za-z])\}?\}?/g, (all, accent: string, letter: string) => {
        const mark = {
          '"': '\u0308',
          "'": '\u0301',
          '`': '\u0300',
          '^': '\u0302',
          '~': '\u0303',
          '=': '\u0304',
          '.': '\u0307',
          u: '\u0306',
          v: '\u030c',
          H: '\u030b',
          c: '\u0327',
          r: '\u030a',
          k: '\u0328',
        }[accent];
        // A command such as \cite starts like an accent.
        return mark && (/[^A-Za-z]/.test(accent) || /[\s{]/.test(all.slice(all.indexOf('\\') + 2, all.indexOf('\\') + 3)))
          ? (letter + mark).normalize('NFC')
          : all;
      })
    : s;

// ---------------------------------------------------------------- pictures
const latin = (b: Uint8Array) => {
  let out = '';
  for (let i = 0; i < b.length; i += 0x8000) out += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return out;
};

/** Where a PDF writes who made it, in the parts that are not compressed. */
function pdfNames(s: string): { from: number; to: number; text: string; hex: boolean }[] {
  const out: { from: number; to: number; text: string; hex: boolean }[] = [];
  for (const m of s.matchAll(/\/Author\s*(?:\(((?:\\[^]|[^\\)])*)\)|<([0-9A-Fa-f\s]*)>)/g)) {
    const hex = m[2] !== undefined;
    const raw = (hex ? m[2] : m[1]) ?? '';
    const from = m.index + m[0].lastIndexOf(raw);
    let text = hex ? (raw.replace(/\s/g, '').match(/../g) ?? []).map((x) => String.fromCharCode(parseInt(x, 16))).join('') : raw.replace(/\\([()\\])/g, '$1');
    if (text.startsWith('\xfe\xff'))
      text = (text.slice(2).match(/[^]{2}/g) ?? []).map((x) => String.fromCharCode(x.charCodeAt(0) * 256 + x.charCodeAt(1))).join('');
    if (text.trim()) out.push({ from, to: from + raw.length, text: text.trim(), hex });
  }
  for (const block of s.matchAll(/<dc:creator>([^]{0,4000}?)<\/dc:creator>/g))
    for (const m of block[1].matchAll(/<rdf:li[^>]*>([^<]*)</g)) {
      const from = block.index + '<dc:creator>'.length + m.index + m[0].indexOf('>') + 1;
      if (m[1].trim()) out.push({ from, to: from + m[1].length, text: m[1].trim(), hex: false });
    }
  return out;
}

export const pdfAuthors = (data: Uint8Array): string[] => [...new Set(pdfNames(latin(data)).map((x) => x.text))];

/** The same picture without the name. Every byte stays where it was, since a PDF counts them. Null when there is no name. */
export function hidePdfAuthor(data: Uint8Array): Uint8Array | null {
  const list = pdfNames(latin(data));
  if (!list.length) return null;
  const out = Uint8Array.from(data);
  for (const { from, to, hex } of list) for (let i = from; i < to; i++) out[i] = hex ? '20'.charCodeAt((i - from) % 2) : 32;
  return out;
}
