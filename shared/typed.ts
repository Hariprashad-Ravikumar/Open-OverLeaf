import diff from 'fast-diff';
import { closeOf } from './latex.js';
import { FORMULAS } from './words.js';

/**
 * Words that somebody typed who doesn't write LaTeX. What stood in the source before keeps its meaning, and a sign that is
 * new is put in so that the page shows it: 5% as 5\%. A percent sign would otherwise swallow the rest of the line.
 */
export interface Typed {
  text: string;
  /** The new signs that LaTeX would have read as something else. */
  signs: string[];
  /** Set when a sign from before is gone and the paper would not compile without it. */
  broken?: string;
}

const BROKEN =
  'A bracket or a $ sign that belongs to LaTeX is gone from these words, and the paper would not compile without it. Put it back, or leave a comment instead.';

const HALVED = 'A LaTeX command is cut in two in these words, and the paper would not compile. Put its two halves together again, or leave a comment instead.';

/** What a sign means where it stands. The words after \url show every sign, and those after \ref are only a name. */
type Where = 'text' | 'math' | 'url' | 'name' | 'verbatim';
/** A command, a sign or a letter. Comments and \verb|...| are one piece. */
interface Unit {
  s: string;
  from: number;
}
interface Frame {
  where: Where;
  shut: string;
}

const VERBATIM = /\\begin\{((?:verbatim|Verbatim|BVerbatim|LVerbatim|lstlisting|minted|comment|alltt)\*?)\}/y;
const VERB = /\\verb\*?([^A-Za-z\s*])[^\n]*?\1/y;
const UNIT = /\\[A-Za-z@]+\*?|\\[^]|\$\$|[^]/uy;
const URL = /^\\(url|nolinkurl|path|href)$/;
const NAME =
  /^\\(begin|end|label|ref|eqref|pageref|autoref|nameref|[cC]ref|vref|cite\w*|\w*cite|nocite|bibitem|includegraphics|input|include|includeonly|bibliography|hyperref|gls\w*|ac\w?|vspace|hspace)\*?$/;
/** Words inside a formula. */
const WORDS = /^\\(text\w*|mbox|hbox|intertext|shortintertext)$/;

const at = (re: RegExp, s: string, i: number) => {
  re.lastIndex = i;
  return re.exec(s);
};
const lineFrom = (s: string, i: number) => at(/[^\n]*/y, s, i)![0];

/** Cuts a text into its pieces. For words that somebody changed, `before` holds the comments and the like that were there. */
function cut(text: string, before?: Set<string>): Unit[] {
  const out: Unit[] = [];
  const put = (s: string) => out.push({ s, from: i });
  // A comment that somebody corrected is still a comment.
  let edited = before ? [...before].filter((c) => c[0] === '%' && !`${text}\n`.includes(`${c}\n`)).length : 0;
  let i = 0;
  /** Where each sign stands for itself, up to this place. */
  let plain = 0;
  for (; i < text.length; i += out.at(-1)!.s.length) {
    if (i >= plain && text[i] === '%') {
      const line = lineFrom(text, i);
      const own = !!before?.has(line);
      const corrected = !own && edited > 0 && /(^|\n)[ \t]*$/.test(text.slice(0, i));
      if (corrected) edited--;
      if (!before || own || corrected) {
        put(line);
        continue;
      }
    }
    if (i >= plain && text[i] === '\\') {
      const verb = at(VERB, text, i)?.[0];
      if (verb && (!before || before.has(verb))) {
        put(verb);
        continue;
      }
      const block = at(VERBATIM, text, i);
      const end = block ? text.indexOf(`\\end{${block[1]}}`, i) : -1;
      if (end > 0) plain = end;
      const link = /\\(?:url|nolinkurl|path|href)\s*\{/y;
      const open = at(link, text, i);
      if (open) plain = Math.max(plain, closeOf(text, i + open[0].length - 1));
    }
    const s = at(UNIT, text, i)![0];
    // A new $ beside the end of a formula is no $$.
    put(s === '$$' && before && !before.has(s) ? '$' : s);
  }
  return out;
}

interface Reading {
  where: Where[];
  /** Whether & stands between the columns of something. */
  columns: boolean[];
  /** Whether it stands inside of anything, where an empty line is an error. */
  inside: boolean[];
  /** Whether each bracket and each formula has its other half. */
  whole: boolean;
}

/** Goes through the pieces and says where each one stands. Only those that count as LaTeX open or close anything. */
function readUnits(text: string, units: Unit[], counts: (i: number) => boolean = () => true): Reading {
  const stack: Frame[] = [{ where: 'text', shut: '' }];
  const args = new Map<number, Where>();
  const [where, columns, inside]: [Where[], boolean[], boolean[]] = [[], [], []];
  let whole = true;
  let verbatim = 0;
  const close = (shut: string) => {
    if (stack.at(-1)!.shut === shut) stack.pop();
    else whole = false;
  };
  const envAt = (i: number) => /^\{([^{}\n]*)\}/.exec(text.slice(i, i + 80))?.[1] ?? '';
  units.forEach(({ s, from }, i) => {
    const top = stack.at(-1)!;
    where.push(from < verbatim ? 'verbatim' : top.where);
    columns.push(top.shut.startsWith('end '));
    inside.push(top.where === 'math' || top.shut === '}');
    if (from < verbatim || !counts(i) || s.startsWith('\\verb') || s[0] === '%') return;
    if (s === '{') stack.push({ where: args.get(from) ?? top.where, shut: '}' });
    else if (s === '}') close('}');
    else if (s === '$' || s === '$$') {
      if (top.shut === s) stack.pop();
      // $a$$b$ is two formulas.
      else if (top.shut === '$') (stack.pop(), stack.push({ where: 'math', shut: '$' }));
      else if (top.where === 'text') stack.push({ where: 'math', shut: s });
      else if (top.where === 'math') whole = false;
    } else if (s === '\\(' || s === '\\[') stack.push({ where: 'math', shut: s === '\\(' ? '\\)' : '\\]' });
    else if (s === '\\)' || s === '\\]') close(s);
    else if (/^\\[A-Za-z@]/.test(s)) {
      const end = from + s.length;
      const name = envAt(end);
      if (s === '\\begin') {
        const block = at(VERBATIM, text, from);
        const over = block ? text.indexOf(`\\end{${block[1]}}`, from) : -1;
        if (over > 0) verbatim = over;
        stack.push({ where: FORMULAS.has(name.replace(/\*$/, '')) ? 'math' : top.where, shut: `end ${name}` });
      } else if (s === '\\end') close(`end ${name}`);
      const kind: Where | null = URL.test(s) ? 'url' : NAME.test(s) ? 'name' : WORDS.test(s) ? 'text' : null;
      if (!kind) return;
      let p = end;
      for (;;) {
        while (/\s/.test(text[p] ?? '')) p++;
        const shut = text[p] === '[' ? closeOf(text, p, 2000) : -1;
        if (shut < 0) break;
        p = shut;
      }
      args.set(p, kind);
    }
  });
  return { where, columns, inside, whole: whole && stack.length === 1 };
}

const SIGNS: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  $: '\\$',
  '&': '\\&',
  '#': '\\#',
  _: '\\_',
  '%': '\\%',
  '^': '\\textasciicircum{}',
  '~': '\\textasciitilde{}',
  // The oldest font encoding, which many papers use, has other signs in these places.
  '<': '\\textless{}',
  '>': '\\textgreater{}',
  '|': '\\textbar{}',
};
const TYPED = new Map(Object.entries(SIGNS).map(([sign, tex]) => [tex, sign]));
/** The way back, for showing people their words as they typed them. */
export const asTyped = (tex: string) => tex.replace(/\\(?:text[a-z]+\{\}|[{}$&#_%])/g, (s) => TYPED.get(s) ?? s);

/** Someone who writes 5\% knows what they do. */
const READY = /^\\[%&#_${}]$/;

/** A new piece, written so that the page shows it. `strict` is for when what is left alone would break the paper. */
function shown(s: string, where: Where, columns: boolean, strict: boolean): string {
  if (where === 'verbatim' || READY.test(s)) return s;
  if (where === 'text') return [...s].map((c) => SIGNS[c] ?? c).join('');
  if (strict && /^[{}]$/.test(s)) return SIGNS[s];
  if (where === 'url') return s;
  if (s === '%') return SIGNS[s];
  // In a formula, x_2 and \alpha are what someone means who types them.
  if (where === 'math' && (/^[$#]+$/.test(s) || (s === '&' && !columns))) return [...s].map((c) => SIGNS[c]).join('');
  return where === 'math' && s === '\\' ? '\\backslash ' : s;
}

/** Whether something was typed into the name of a command, as in \\r5ef. */
function halved(was: Unit[], units: Unit[], now: string): boolean {
  const count = (list: Unit[], s: string) => list.filter((u) => u.s === s).length;
  const names = new Set(was.map((u) => u.s).filter((s) => /^\\[A-Za-z]{2,}$/.test(s)));
  return [...names].some((s) => {
    if (count(units, s) >= count(was, s)) return false;
    for (let k = 1; k < s.length; k++) {
      // Right behind the backslash only something without a space, since \% and the like stand in many texts.
      const between = k > 1 ? String.raw`[A-Za-z]{0,20}[^A-Za-z\\{}\n][^\\{}\n]{0,40}?` : String.raw`[A-Za-z]{0,20}[^A-Za-z\\{}\s][^\\{}\s]{0,40}?`;
      if (new RegExp(String.raw`\\${s.slice(1, k)}${between}${s.slice(k)}(?![A-Za-z])`).test(now)) return true;
    }
    return false;
  });
}

/** Turns what somebody typed over `old` into LaTeX that says the same. */
export function typedText(old: string, now: string): Typed {
  if (old === now) return { text: now, signs: [] };
  const was = cut(old);
  const units = cut(now, new Set(was.flatMap((u) => (u.s === '$$' || (u.s.length > 1 && (u.s[0] === '%' || u.s.startsWith('\\verb'))) ? [u.s] : []))));
  const ids = new Map<string, string>();
  // Each different piece as a letter of its own. Surrogates are skipped, because half of a pair is no letter.
  const letters = (list: Unit[]) =>
    list.map(({ s }) => ids.get(s) ?? ids.set(s, String.fromCharCode(ids.size < 0xd7ff ? ids.size + 1 : ids.size + 0x801)).get(s)!).join('');
  /** The piece of the old text that each one is, or -1. */
  const from: number[] = [];
  /** Where pieces were taken out. */
  const cuts = new Set<number>();
  let a = 0;
  for (const [op, s] of diff(letters(was), letters(units))) {
    if (op === diff.INSERT) for (const _ of s) from.push(-1);
    else if (op === diff.DELETE) {
      a += s.length;
      cuts.add(from.length);
    } else for (const _ of s) from.push(a++);
  }
  const before = readUnits(old, was);
  const comment = (s: string) => s[0] === '%' && s.length > 1;
  const write = (kept: (i: number) => boolean, strict: boolean): Typed => {
    const reading = readUnits(now, units, kept);
    const signs = new Set<string>();
    let text = '';
    units.forEach(({ s }, i) => {
      const where = reading.where[i];
      // x_2 was in a formula, or f_1 in a \ref, and that is gone.
      const lost = kept(i) && /^[_^&]$/.test(s) && where === 'text' && ['math', 'name', 'url'].includes(before.where[from[i]]);
      if (comment(s) || (kept(i) && !lost)) return void (text += s);
      if (s === '\n' && reading.inside[i] && /\n[ \t]*$/.test(text)) return void (text += ' ');
      const next = shown(s, where, reading.columns[i], strict);
      if (next !== s) signs.add(s);
      text += next;
    });
    return { text, signs: [...signs] };
  };
  if (halved(was, units, now)) return { ...write((i) => from[i] >= 0, false), broken: HALVED };
  const right = (t: Typed) => !before.whole || readUnits(t.text, cut(t.text)).whole;
  const stayed = (i: number) => from[i] >= 0;
  const first = write(stayed, false);
  if (right(first)) return first;
  const careful = write(stayed, true);
  if (right(careful)) return careful;
  // A $ that was half of a formula can be the one of a price now. So nothing in a changed word counts as LaTeX any more.
  const fresh = new Set<number>();
  const spread = (i: number, by: 1 | -1) => {
    for (; units[i] && !/\s/.test(units[i].s); i += by) fresh.add(i);
  };
  units.forEach((_, i) => from[i] < 0 && (spread(i, 1), spread(i, -1)));
  for (const i of cuts) (spread(i, 1), spread(i - 1, -1));
  const command = [...fresh].some((i) => from[i] >= 0 && /^\\[A-Za-z@]/.test(units[i].s));
  const last = write((i) => stayed(i) && !fresh.has(i), true);
  return !command && right(last) ? last : { ...first, broken: BROKEN };
}
