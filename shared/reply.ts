import { HttpError } from './errors.js';
import { cleanRelPath } from './paths.js';

/** The answers to a decision letter: one entry for each point that a reviewer made. */

export type PointState = 'todo' | 'done' | 'disagree';
export const STATES: PointState[] = ['todo', 'done', 'disagree'];

/** Where the paper shows what was done about a point, with the text as it was when it was linked. */
export interface PointLink {
  kind: 'place' | 'change' | 'version';
  file: string;
  line: number | null;
  quote: string;
  /** What stood there before. */
  was?: string;
  /** The version that the change is counted from. */
  since?: string;
}

export interface NewPoint {
  reviewer: string;
  /** The heading above it in the letter, such as "Minor comments". */
  part: string;
  /** The reviewer's own number. Empty when there was none. */
  label: string;
  text: string;
}

export interface ReplyPoint extends NewPoint {
  id: string;
  answer: string;
  state: PointState;
  links: PointLink[];
  /** Goes up with every change, so that nobody writes over what they have not seen. */
  version: number;
  by: string | null;
  at: number;
}

export const pointName = (p: Pick<NewPoint, 'label' | 'part'>) => {
  const own = p.label ? `point ${p.label}` : 'comment';
  const name = p.part ? `${p.part}, ${own}` : own;
  return name.charAt(0).toUpperCase() + name.slice(1);
};

// ---------------------------------------------------------------- reading the letter
/** A line without the dashes, stars and hashes that set headings apart. */
function bare(line: string): string {
  const mark = (c: string | undefined, more: string) => c !== undefined && (more.includes(c) || !c.trim());
  let [from, to] = [0, line.length];
  while (from < to && mark(line[from], '>*_=~#|-')) from++;
  while (to > from && mark(line[to - 1], '*_=~|-')) to--;
  return line.slice(from, to);
}

const ORDINAL: Record<string, string> = { first: '1', second: '2', third: '3', fourth: '4', fifth: '5' };
const TALK = String.raw`(?:comments?|reports?|reviews?|remarks?|feedback|evaluation|assessment|responses?|suggestions?)`;
/** What may follow the name of a reviewer in a heading: nothing, a note in parentheses, a code after dashes, or a colon and the text. */
const AFTER = String.raw`(?:['’]s?)?\s*(?:${TALK}(?:\s+(?:to|for)\s+(?:the\s+)?authors?)?\s*)?(?:\((?:[^()]|\([^()]*\))*\)\s*)?(?:(?:--+|[–—])[^:]*)?`;
const REVIEWER = new RegExp(
  String.raw`^(?:${TALK}\s+(?:from|by|of|for)\s+)?(?:the\s+)?(?:(?:second|third|fourth)\s+(?=report))?(?:report\s+(?:of|by)\s+(?:the\s+)?)?(?:official\s+review\s+of\s+\S+\s+by\s+)?(?:(first|second|third|fourth|fifth)\s+)?(?:anonymous\s+)?(reviewer|referee|review)\s*(?:#|no\.?|number|:)?\s*([A-Za-z\d]{4}|\d{1,2}|[A-Z]|[IVX]{1,4})?(?![\w])${AFTER}(?:([:.])\s*(.*))?$`,
  'i',
);
const EDITOR = new RegExp(
  String.raw`^(?:${TALK}\s+(?:from|by|of)\s+)?(?:the\s+)?((?:associate|academic|handling|managing|section|guest|deputy|senior)\s+editor|editor(?:-in-chief)?|meta-?reviewer|area chair)(?:['’]s)?(\s+${TALK})?(?:\s+(?:to|for)\s+(?:the\s+)?authors?)?\s*(?:(:)\s*(.*))?$`,
  'i',
);
/** A heading over all reviews together. */
const GROUP = new RegExp(
  String.raw`^(?:(?:reviewers?|referees?)(?:\(s\))?['’]?s?['’]?\s+${TALK}|${TALK}\s+(?:from|by|of)\s+(?:the\s+)?(?:editors?\s+and\s+)?(?:reviewers|referees))\b.{0,40}$`,
  'i',
);
/** Lines of a form that carry no text of their own. */
const FORM =
  /^(?:(?:confidential\s+)?(?:comments?|remarks|review comments|report|text)(?:\s+(?:to|for)\s+(?:the\s+)?(?:authors?|editors?))?(?:\s*\(.*\))?\s*:?|submission\s*:.*|title\s*:.*|authors?\s*:.*|score\s*:.*|recommendation\s*:.*|overall evaluation\s*:?|please use the space provided.*)$/i;
const FOOTER =
  /^(?:in compliance with (?:data protection|gdpr)|this (?:e-?mail|message) (?:and|is|was|contains)|-+\s*end of|to (?:submit|upload) (?:a|your) revis|when (?:submitting|revising) your)/i;
const PARTS = String.raw`(?:(?:major|minor|specific|general|detailed|technical|other|additional|main|editorial|further|line[- ]by[- ]line|critical)\s+(?:points?|comments?|issues?|concerns?|remarks?|revisions?|corrections?|questions?|suggestions?|weaknesses|strengths)|summary(?: of (?:the )?(?:paper|review|contributions?))?|strengths?|weaknesses|strengths and weaknesses|questions?(?: for (?:the )?authors?)?|limitations|typos|requested changes|suggestions|significance|originality|clarity|soundness)`;
const PART = new RegExp(String.raw`^${PARTS}(?:\s*\([^)]*\))?\s*:?$`, 'i');
/** The same with the text behind it, as people paste it from a web form. */
const PART_AND_TEXT = new RegExp(String.raw`^(${PARTS})\s*:[*_]*\s+(\S.*)$`, 'i');
/** A mark in numbers. It says how the reviewer judged and asks for nothing. */
const RATING =
  /^((?:(?:overall|final|preliminary)\s+)?(?:rating|confidence|score|recommendation|soundness|presentation|contribution|assessment|evaluation|novelty|significance|originality|clarity|quality|reproducibility|excitement|technical quality|reviewer['’]?s? confidence|overall)(?:\s+(?:score|rating|assessment|level))?)\s*:\s*(.*)$/i;
const VALUE = /^-?\d+(?:\.\d+)?(?:\s*\/\s*\d+)?(?:$|[\s:(.,-].{0,140}$)/;
/** Lines of a form about the review, not about the paper. */
const FORMAL = /^(?:flag for ethics review|code of conduct|details of ethics concerns|first time reviewer|responsible reviewing(?: acknowledgement)?)\s*:/i;
const NOTHING = /^(?:none|n\/?a|no|nothing|nil|not applicable|no (?:further )?(?:questions|comments))\s*[.!]?$/i;
const GOODBYE =
  /^(?:we (?:very much )?look forward to (?:receiving|hearing|your|seeing).{0,120}|(?:yours|very truly yours|sincerely)(?:\s+(?:sincerely|faithfully|truly|yours))?|(?:with\s+)?(?:my\s+|our\s+)?(?:kind|best|warm)(?:est)?\s+(?:regards|wishes)|regards|cordially|respectfully)\s*[,.]?$/i;

/** `next` is the line below. An editor alone on a line is a heading when a comment to the authors follows, and a signature otherwise. */
function reviewerOf(line: string, next: string): { name: string; rest: string } | null {
  const t = bare(line);
  if (!t || t.length > 2000 || !/^.{0,60}(?:review|referee|editor|area chair)/i.test(t)) return null;
  const e = EDITOR.exec(t);
  if (e && (e[2] || e[3] || /^(?:comments?|remarks)\s+(?:to|for)\b/i.test(bare(next)))) {
    const name = e[1].toLowerCase();
    return { name: name.charAt(0).toUpperCase() + name.slice(1), rest: e[4] ?? '' };
  }
  const m = REVIEWER.exec(t);
  if (!m) return null;
  const [, ordinal, word, id, mark, rest = ''] = m;
  const who = ordinal ? ORDINAL[ordinal.toLowerCase()] : (id ?? '');
  // "Review" alone, or a word of four letters after it, is ordinary text.
  if (!who && (/^review$/i.test(word) || (!mark && !/report|comment/i.test(t)))) return null;
  if (id?.length === 4 && (!/\d/.test(id) || /^\d+$/.test(id)) && !/official review/i.test(t)) return null;
  // "Reviewer 1. Good." can't be told from a sentence, so a full stop has to end the line.
  if (mark === '.' && rest) return null;
  const kind = /^referee$/i.test(word) ? 'Referee' : 'Reviewer';
  return { name: `${kind} ${who.length === 1 ? who.toUpperCase() : who}`.trim(), rest };
}

interface Mark {
  scheme: string;
  n: number;
  label: string;
  rest: string;
  indent: number;
}

const MARKS: [string, RegExp][] = [
  ['word', /^(?:comment|point|question|issue|remark|concern|item|major|minor)\s*(?:comment|point|issue)?\s*#?\s*(\d{1,2})\s*(?:[.:)–—-]+|$)\s*(.*)$/i],
  ['letter', /^\(?(?:R\d{1,2}[.-])?[QCPMW]\.?(\d{1,2})\)?\s*[.:)–—-]\s*(.*)$/],
  ['sub', /^(\d{1,2}\.\d{1,2})(?:\.|\)|:)?\s+(?=\p{Lu}|["“(])(.*)$/u],
  ['num', /^#?(\d{1,3})\s*[.):](?!\d)\s*(.*)$/],
  ['paren', /^\((\d{1,2})\)\s*(.*)$/],
  ['dash', /^(\d{1,2})\s+[–—-]\s+(.*)$/],
  ['alpha', /^\(?([a-h])\)\s+(.*)$/],
  ['roman', /^\(?(i{1,3}|iv|vi{0,3}|ix|x)[).]\s+(.*)$/],
  ['bullet', /^([-*•–·▪◦])\s+(.*)$/],
];
const ROMAN = ['', 'i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x'];

function marksOf(line: string): Mark[] {
  const indent = /^\s*/.exec(line)![0].length;
  // Bold numbers, as in **1.**
  const t = line.trim().replace(/^\*\*(.{1,20}?)\*\*/, '$1');
  const out: Mark[] = [];
  for (const [scheme, re] of MARKS) {
    const m = re.exec(t);
    if (!m) continue;
    const n =
      scheme === 'alpha'
        ? m[1].charCodeAt(0) - 96
        : scheme === 'roman'
          ? ROMAN.indexOf(m[1])
          : scheme === 'bullet'
            ? 0
            : scheme === 'sub'
              ? Number(m[1].split('.')[1])
              : Number(m[1]);
    out.push({ scheme, n, label: scheme === 'bullet' ? '' : m[1], rest: m[2], indent });
  }
  return out;
}

/** The lines that start a point, for the way of counting that this text uses. */
function starts(lines: string[], from: number): Map<number, Mark> | null {
  const found = new Map<string, { marks: Map<number, Mark>; first: number }>();
  const all = lines.map(marksOf);
  for (const [scheme] of MARKS) {
    const marks = new Map<number, Mark>();
    let expected = scheme === 'bullet' ? 0 : 1;
    let least = Infinity;
    let chapter = '';
    for (const [i, list] of all.entries()) {
      const m = list.find((x) => x.scheme === scheme);
      if (!m) continue;
      if (scheme === 'bullet') {
        least = Math.min(least, m.indent);
        marks.set(i, m);
        continue;
      }
      const blank = i === 0 || !lines[i - 1].trim();
      const own = scheme === 'sub' ? m.label.split('.')[0] : '';
      // Numbers go up by one. A new list may start over after an empty line, or go on from the part before.
      const next = m.n === expected || (marks.size > 0 && m.n === expected + 1 && blank);
      const again = (m.n === 1 && marks.size > 1 && blank) || (scheme === 'sub' && own !== chapter && m.n === 1);
      const goesOn = !marks.size && from > 1 && m.n === from;
      if (!next && !again && !goesOn) continue;
      marks.set(i, m);
      chapter = own;
      expected = m.n + 1;
    }
    if (scheme === 'bullet') for (const [i, m] of marks) if (m.indent > least + 1) marks.delete(i);
    if (marks.size) found.set(scheme, { marks, first: [...marks.keys()][0] });
  }
  const counted = [...found].filter(([s, f]) => s !== 'bullet' && (f.marks.size > 1 || f.first === 0 || !lines[f.first - 1]?.trim()));
  // The outermost list comes first. One of a kind only counts when nothing longer is there.
  const several = counted.filter(([, f]) => f.marks.size > 1);
  const best = (several.length ? several : counted).sort((a, b) => a[1].first - b[1].first)[0];
  if (best) return best[1].marks;
  const bullets = found.get('bullet');
  return bullets && bullets.marks.size > 1 ? bullets.marks : null;
}

/** Joins the lines of a paragraph that a mail program broke, and keeps the ones someone broke. */
function unwrap(lines: string[]): string {
  const out: string[] = [];
  for (const line of lines) {
    const last = out[out.length - 1];
    if (last?.trim() && line.trim() && !marksOf(line).length && (last.trim().length > 38 || /^[\p{Ll}\d(]/u.test(line.trim())))
      out[out.length - 1] = `${last.trimEnd()} ${line.trim()}`;
    else out.push(line.trimEnd());
  }
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const paragraphs = (lines: string[]): string[] => {
  const out: string[][] = [[]];
  for (const l of lines) l.trim() ? out[out.length - 1].push(l) : out[out.length - 1].length && out.push([]);
  let list = out.filter((p) => p.length);
  // Text copied from a web page has one long line for each paragraph and no empty ones.
  if (list.length === 1 && list[0].length > 1 && list[0].every((l) => l.length > 120)) list = list[0].map((l) => [l]);
  return list.map(unwrap).filter((p) => !/^(?:dear|to the)\s.{0,60}[,:]$/i.test(p));
};

export interface Rating {
  reviewer: string;
  /** Such as "Rating: 6". */
  text: string;
}

/** Takes a review apart. A summary in front of numbered points becomes a point of its own. Marks go into `ratings`. */
function pointsOf(reviewer: string, all: string[], ratings: Rating[]): NewPoint[] {
  // "Best regards" and the names below it end a review, unless a good deal follows.
  const bye = all.findIndex(
    (l, i) => GOODBYE.test(bare(l)) && all.slice(i).filter((x) => x.trim()).length <= 10 && !all.slice(i + 1).some((x) => marksOf(x).length),
  );
  const lines = bye < 0 ? all : all.slice(0, bye);
  const parts: { part: string; lines: string[] }[] = [{ part: '', lines: [] }];
  const heading = (t: string) => t.replace(/\s*:$/, '').replace(/^./, (c) => c.toUpperCase());
  // One line like this can be a sentence. Several are a form.
  const form = lines.filter((l) => PART_AND_TEXT.test(bare(l)) || RATING.test(bare(l))).length > 1;
  for (const [i, line] of lines.entries()) {
    const t = bare(line);
    const mark = RATING.exec(t);
    if (mark) {
      // The value may stand on the line below.
      const below = mark[2] ? '' : (lines.slice(i + 1, i + 3).find((l) => l.trim()) ?? '');
      const value = mark[2].replace(/^\W+/, (x) => (x.trim() === '-' ? '-' : '')) || bare(below);
      if (VALUE.test(value)) {
        ratings.push({ reviewer, text: `${heading(mark[1])}: ${value}` });
        if (!mark[2]) lines[lines.indexOf(below, i + 1)] = '';
        parts.push({ part: '', lines: [] });
        continue;
      }
    }
    if (FORMAL.test(t)) {
      parts.push({ part: '', lines: [] });
      continue;
    }
    const both = form ? PART_AND_TEXT.exec(t) : null;
    if (both) {
      parts.push({ part: heading(both[1]), lines: [both[2].replace(/^[*_\s]+/, '')] });
      continue;
    }
    if (t && t.length < 80 && PART.test(t)) parts.push({ part: t.replace(/\s*:$/, '').replace(/^./, (c) => c.toUpperCase()), lines: [] });
    else if (!FORM.test(t) && !/^\s*[-*_=~#]{4,}\s*$/.test(line)) parts[parts.length - 1].lines.push(line);
  }
  const out: NewPoint[] = [];
  let count = 0;
  for (const { part, lines: own } of parts) {
    if (NOTHING.test(own.join(' ').trim())) continue;
    const marks = starts(own, count + 1);
    const add = (label: string, text: string) => text && out.push({ reviewer, part, label, text });
    if (!marks) {
      for (const p of paragraphs(own)) add('', p);
      continue;
    }
    const at = [...marks.keys()];
    add('', unwrap(own.slice(0, at[0])));
    for (const [k, i] of at.entries()) {
      const m = marks.get(i)!;
      const last = k === at.length - 1;
      add(m.label, unwrap([m.rest, ...own.slice(i + 1, last ? own.length : at[k + 1])]));
      count = m.n;
    }
  }
  return out;
}

/** Takes a decision letter apart into the points that need an answer. `before` is the editor's letter on top, and `ratings` are marks that need no answer. */
export function splitLetter(letter: string): { before: string; points: NewPoint[]; ratings: Rating[] } {
  const ratings: Rating[] = [];
  let lines = letter
    .slice(0, 2_000_000)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u00a0\u2007\u202f]/g, ' ')
    .replace(/[\u200b\ufeff]/g, '')
    .split('\n');
  const filled = lines.filter((l) => l.trim());
  if (filled.length && filled.filter((l) => /^\s*>/.test(l)).length > filled.length / 2) lines = lines.map((l) => l.replace(/^\s*(?:>\s?)+/, ''));

  const before: string[] = [];
  const reviews: { name: string; lines: string[] }[] = [];
  let now: string[] = before;
  let over = false;
  for (const [i, line] of lines.entries()) {
    const t = bare(line);
    const head = reviewerOf(line, lines.slice(i + 1, i + 4).find((l) => l.trim()) ?? '');
    if (head) {
      reviews.push({ name: head.name, lines: (now = head.rest ? [head.rest] : []) });
      over = false;
    } else if (GROUP.test(t)) {
      reviews.push({ name: 'Reviewer', lines: (now = []) });
      over = false;
    } else if (reviews.length && FOOTER.test(t)) over = true;
    else if (!over) now.push(line);
  }
  if (!reviews.length) return { before: '', points: pointsOf('Reviewer', lines, ratings), ratings };

  const points = new Map<string, NewPoint[]>();
  for (const r of reviews) {
    // Journals with a form print every yes and no, and then the next question.
    if (/^\s*(?:yes|no|partly|n\/a|not applicable|i don['’]t know)\.?\s*$/i.test(r.lines.find((l) => l.trim()) ?? '')) continue;
    points.set(r.name, [...(points.get(r.name) ?? []), ...pointsOf(r.name, r.lines, ratings)]);
  }
  return { before: before.join('\n').trim(), points: [...points.values()].flat(), ratings };
}

// ---------------------------------------------------------------- keeping the answers
const clip = (v: unknown, most: number) => String(v ?? '').slice(0, most);

function cleanLinks(v: unknown): PointLink[] {
  const out: PointLink[] = [];
  for (const l of Array.isArray(v) ? v.slice(0, 40) : []) {
    if (!l || !['place', 'change', 'version'].includes(l.kind)) continue;
    let file: string;
    try {
      file = cleanRelPath(l.file);
    } catch {
      continue;
    }
    const link: PointLink = { kind: l.kind, file, line: Number.isInteger(l.line) && l.line > 0 ? l.line : null, quote: clip(l.quote, 20_000) };
    if (l.was) link.was = clip(l.was, 20_000);
    if (l.since) link.since = clip(l.since, 200);
    if (link.quote || link.was) out.push(link);
  }
  return out;
}

/** A deleted point, and where it stood. */
export interface GonePoint {
  point: ReplyPoint;
  ord: number;
}

/** The points of one project. It checks and changes them; the server and the page keep them in their own ways. */
export class ReplyBook {
  constructor(
    public points: ReplyPoint[],
    private newId: () => string,
    private now: () => number = Date.now,
    /** What was deleted and can still come back. */
    public gone: GonePoint[] = [],
  ) {}

  private find(id: string, version: unknown): number {
    const i = this.points.findIndex((p) => p.id === id);
    if (i < 0) throw new HttpError(404, 'This point is no longer there. Someone deleted or merged it.');
    if (this.points[i].version !== version) throw new HttpError(409, `${this.points[i].by ?? 'Someone'} changed this point in the meantime.`);
    return i;
  }

  private make(p: NewPoint): ReplyPoint {
    return {
      id: this.newId(),
      reviewer: clip(p.reviewer, 80).trim() || 'Reviewer',
      part: clip(p.part, 120).trim(),
      label: clip(p.label, 12).trim(),
      text: clip(p.text, 100_000).trim(),
      answer: '',
      state: 'todo',
      links: [],
      version: 1,
      by: null,
      at: this.now(),
    };
  }

  /** New points go behind the ones the same reviewer has. */
  add(list: unknown): ReplyPoint[] {
    const next = (Array.isArray(list) ? (list as NewPoint[]) : []).filter((p) => String(p?.text ?? '').trim()).map((p) => this.make(p));
    if (!next.length) throw new HttpError(400, 'There is no text to add');
    if (this.points.length + next.length > 2000) throw new HttpError(400, 'That is more than 2000 points');
    for (const p of next) {
      let at = this.points.length;
      while (at && this.points[at - 1].reviewer !== p.reviewer) at--;
      this.points.splice(at || this.points.length, 0, p);
    }
    return next;
  }

  change(id: string, version: unknown, change: Record<string, unknown>, by: string): ReplyPoint {
    const i = this.find(id, version);
    const p = { ...this.points[i] };
    if (change.state !== undefined) {
      if (!STATES.includes(change.state as PointState)) throw new HttpError(400, 'That is not a state a point can have');
      p.state = change.state as PointState;
    }
    if (change.answer !== undefined) p.answer = clip(change.answer, 200_000);
    if (change.links !== undefined) p.links = cleanLinks(change.links);
    if (change.label !== undefined) p.label = clip(change.label, 12).trim();
    if (change.part !== undefined) p.part = clip(change.part, 120).trim();
    if (change.reviewer !== undefined) p.reviewer = clip(change.reviewer, 80).trim() || p.reviewer;
    if (change.text !== undefined) {
      p.text = clip(change.text, 100_000).trim();
      if (!p.text) throw new HttpError(400, 'A point needs some text');
    }
    return (this.points[i] = { ...p, version: p.version + 1, by, at: this.now() });
  }

  /** Cuts the text in two. The answer stays with the first half. */
  split(id: string, version: unknown, at: unknown, by: string): void {
    const i = this.find(id, version);
    const p = this.points[i];
    const cut = Number(at);
    const [head, tail] = [p.text.slice(0, cut).trim(), p.text.slice(cut).trim()];
    if (!Number.isInteger(cut) || !head || !tail) throw new HttpError(400, 'Put the cursor where the second point starts, inside the text');
    this.points[i] = { ...p, text: head, version: p.version + 1, by, at: this.now() };
    this.points.splice(i + 1, 0, this.make({ ...p, label: '', text: tail }));
  }

  /** Joins a point to the one above it. */
  merge(id: string, version: unknown, by: string): void {
    const i = this.find(id, version);
    const [above, p] = [this.points[i - 1], this.points[i]];
    if (!above || above.reviewer !== p.reviewer) throw new HttpError(400, 'This is the first point of this reviewer, so there is none above to join it to');
    const both = (a: string, b: string) => [a, b].filter(Boolean).join('\n\n');
    this.points[i - 1] = {
      ...above,
      text: both(above.text, p.text),
      answer: both(above.answer, p.answer),
      state: above.state === p.state ? above.state : 'todo',
      links: [...above.links, ...p.links],
      version: above.version + 1,
      by,
      at: this.now(),
    };
    this.points.splice(i, 1);
  }

  /** Deletes a point as this person saw it. Someone may be writing an answer to it. */
  remove(id: string, version: unknown): void {
    const i = this.find(id, version);
    this.gone.push({ point: this.points[i], ord: i });
    this.points = this.points.filter((_, k) => k !== i);
  }

  clear(): void {
    this.gone.push(...this.points.map((point, ord) => ({ point, ord })));
    this.points = [];
  }

  /** Puts deleted points back where they stood. They keep their version, so an answer that was on its way still fits. */
  restore(ids: unknown): void {
    const want = new Set(Array.isArray(ids) ? ids : []);
    const back = this.gone.filter((g) => want.has(g.point.id)).sort((a, b) => a.ord - b.ord);
    if (!back.length) throw new HttpError(404, 'This point cannot be brought back. It was joined to another one, or deleted long ago.');
    this.gone = this.gone.filter((g) => !want.has(g.point.id));
    this.points = [...this.points];
    for (const g of back) this.points.splice(Math.min(g.ord, this.points.length), 0, g.point);
  }
}

// ---------------------------------------------------------------- places in the paper
/** Finds a linked passage in the text as it is now. Spaces and line breaks may have changed. */
export function relocate(link: PointLink, text: string): { line: number | null; there: boolean } {
  const words = link.quote.trim().split(/\s+/).filter(Boolean).slice(0, 400);
  if (!words.length) return { line: link.line, there: true };
  const at = text.search(new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+')));
  return at < 0 ? { line: link.line, there: false } : { line: text.slice(0, at).split('\n').length, there: true };
}

export interface Passage {
  file: string;
  line: number;
  quote: string;
  was: string;
}

/** What a unified diff changes, without the unchanged lines around it. */
export function passagesOf(file: string, diff: string): Passage[] {
  const out: Passage[] = [];
  let line = 0;
  let open: Passage | null = null;
  for (const l of diff.split('\n')) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (hunk) {
      line = Number(hunk[1]);
      open = null;
    } else if (!line || l.startsWith('\\')) continue;
    else if (l[0] === '+' || l[0] === '-') {
      if (!open) out.push((open = { file, line, quote: '', was: '' }));
      const side = l[0] === '+' ? 'quote' : 'was';
      open[side] += `${open[side] ? '\n' : ''}${l.slice(1)}`;
      if (l[0] === '+') line++;
    } else {
      open = null;
      line++;
    }
  }
  return out.filter((p) => p.quote.trim() || p.was.trim());
}

/** The commands a paper defines for itself, as lines that define them again elsewhere. */
export function macrosOf(texts: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const group = (s: string, i: number) => {
    let depth = 0;
    for (let j = i; j < s.length; j++) {
      if (s[j] === '\\') j++;
      else if (s[j] === '{') depth++;
      else if (s[j] === '}' && --depth === 0) return s.slice(i, j + 1);
    }
    return null;
  };
  for (const raw of texts) {
    const s = raw.replace(/(^|[^\\])%.*$/gm, '$1');
    for (const m of s.matchAll(
      /\\(?:(?:re)?newcommand|providecommand|DeclareRobustCommand)\*?\s*\{?\s*\\([A-Za-z]+)\s*\}?\s*((?:\[[^\]]{0,200}\]){0,2})\s*(?=\{)/g,
    )) {
      const body = group(s, m.index + m[0].length);
      if (body && body.length < 2000 && !/@/.test(body)) out.set(m[1], `\\providecommand{\\${m[1]}}${m[2]}${body}`);
    }
    for (const m of s.matchAll(/\\DeclareMathOperator(\*?)\s*\{?\s*\\([A-Za-z]+)\s*\}?\s*(?=\{)/g)) {
      const body = group(s, m.index + m[0].length);
      if (body && body.length < 500) out.set(m[2], `\\providecommand{\\${m[2]}}{\\operatorname${m[1]}${body}}`);
    }
    for (const m of s.matchAll(/\\def\s*\\([A-Za-z]+)\s*(?=\{)/g)) {
      const body = group(s, m.index + m[0].length);
      if (body && body.length < 2000 && !/[@#]/.test(body)) out.set(m[1], `\\providecommand{\\${m[1]}}${body}`);
    }
  }
  return out;
}

/** The paragraph around a line, for quoting. A very long one is cut at the end of a line. */
export function paragraphAt(text: string, line: number): { line: number; quote: string } {
  const lines = text.split('\n');
  let from = Math.min(Math.max(1, line), lines.length) - 1;
  let to = from;
  const ends = (l: string) =>
    !l.trim() || /^\s*\\(?:(?:begin|end)\s*\{document\}|(?:chapter|(?:sub){0,2}section|maketitle|bibliography\w*|appendix)\b)/.test(l);
  while (from > 0 && !ends(lines[from - 1]) && line - from < 15) from--;
  while (to < lines.length - 1 && !ends(lines[to + 1]) && to - from < 30) to++;
  return {
    line: from + 1,
    quote: lines
      .slice(from, to + 1)
      .join('\n')
      .trim(),
  };
}
