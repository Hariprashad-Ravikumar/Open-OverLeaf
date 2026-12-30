import katex from 'katex';
import 'katex/dist/katex.min.css';
import { EditorSelection, StateEffect, StateField, type EditorState, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import type { Symbols } from '../api';
import { live } from '../live';

/**
 * The visual editor. The document stays LaTeX and everyone still edits the same text; this only
 * changes how it looks. Whatever the cursor is in shows its source, so nothing is hidden for good.
 */
export interface VisualContext {
  projectId: string;
  files: () => string[];
  symbols: () => Symbols | null;
}

interface Piece {
  from: number;
  to: number;
  /** Shows as source while the cursor is between these. Defaults to from and to. */
  live?: [number, number];
  deco: Range<Decoration>[];
}

const toggleSetup = StateEffect.define<null>();

class Box extends WidgetType {
  constructor(
    readonly key: string,
    readonly make: () => HTMLElement,
    readonly tall = false,
  ) {
    super();
  }
  eq(o: Box) {
    return o.key === this.key;
  }
  toDOM(view: EditorView) {
    const el = this.make();
    if (el.dataset.setup) el.onmousedown = (e) => (e.preventDefault(), view.dispatch({ effects: toggleSetup.of(null) }));
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

const el = (tag: string, cls: string, text = '') => {
  const n = document.createElement(tag);
  n.className = cls;
  n.textContent = text;
  return n;
};
const inline = (from: number, to: number, key: string, make: () => HTMLElement) => Decoration.replace({ widget: new Box(key, make) }).range(from, to);
const block = (from: number, to: number, key: string, make: () => HTMLElement) =>
  Decoration.replace({ widget: new Box(key, make, true), block: true }).range(from, to);
const hide = (from: number, to: number) => Decoration.replace({}).range(from, to);
const mark = (from: number, to: number, cls: string) => Decoration.mark({ class: cls }).range(from, to);

/** Index just past the bracket that closes the one at `i`, or -1. */
function closeOf(s: string, i: number): number {
  const open = s[i];
  const shut = open === '{' ? '}' : ']';
  let depth = 0;
  for (let k = i; k < s.length && k < i + 20_000; k++) {
    if (s[k] === '\\') k++;
    else if (s[k] === open) depth++;
    else if (s[k] === shut && --depth === 0) return k + 1;
  }
  return -1;
}

const MATH_ENV = 'equation|align|gather|multline|alignat|flalign|eqnarray|displaymath|math';
const NAMED: Record<string, string> = {
  abstract: 'Abstract',
  theorem: 'Theorem',
  lemma: 'Lemma',
  proof: 'Proof',
  definition: 'Definition',
  corollary: 'Corollary',
  proposition: 'Proposition',
  remark: 'Remark',
  example: 'Example',
  quote: '',
  quotation: '',
  center: '',
  acknowledgments: 'Acknowledgments',
};
const STYLE: Record<string, string> = { textbf: 'v-b', textit: 'v-i', emph: 'v-i', underline: 'v-u', texttt: 'v-tt', textsc: 'v-sc', textsl: 'v-i' };
const HEAD: Record<string, number> = { part: 1, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5 };

/** The person's own simple macros, so their math renders too. */
export function macrosOf(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of src.matchAll(/\\(?:re)?newcommand\*?\s*\{?(\\[A-Za-z]+)\}?\s*(?:\[\d\])?\s*\{/g)) {
    const at = m.index! + m[0].length - 1;
    const end = closeOf(src, at);
    if (end > 0) out[m[1]] = src.slice(at + 1, end - 1);
  }
  for (const m of src.matchAll(/\\DeclareMathOperator(\*?)\s*\{(\\[A-Za-z]+)\}\s*\{([^}]*)\}/g)) out[m[2]] = `\\operatorname${m[1]}{${m[3]}}`;
  return out;
}

const mathCache = new Map<string, string>();
let mathMacros = '';
export function math(tex: string, display: boolean, macros: Record<string, string>): HTMLElement {
  const box = el(display ? 'div' : 'span', display ? 'v-math-block' : 'v-math');
  const known = JSON.stringify(macros);
  if (known !== mathMacros) {
    mathCache.clear();
    mathMacros = known;
  }
  const key = `${display}${tex}`;
  let html = mathCache.get(key);
  if (html === undefined) {
    const clean = tex.replace(/\\label\s*\{[^}]*\}/g, '').replace(/\\(?:nonumber|notag)\b/g, '');
    html = katex.renderToString(clean, { displayMode: display, throwOnError: false, macros: { ...macros }, strict: 'ignore', trust: false, maxExpand: 500 });
    if (mathCache.size > 3000) mathCache.clear();
    mathCache.set(key, html);
  }
  // KaTeX builds this from the formula with trust off, so it holds no links, scripts or outside content.
  box.innerHTML = html;
  return box;
}

const tidy = (s: string) =>
  s
    .replace(/\\(?:textbf|textit|emph|texttt|textsc|underline|thanks)\s*\{([^{}]*)\}/g, '$1')
    .replace(/\s*\\and\b\s*/g, ', ')
    .replace(/\\\\(?:\[[^\]]*\])?/g, ' ')
    .replace(/\\today\b/g, new Date().toLocaleDateString(undefined, { dateStyle: 'long' }))
    .replace(/\\([%&_#$])/g, '$1')
    .replace(/\\[A-Za-z]+\*?/g, '')
    .replace(/[{}]/g, '')
    .replace(/~/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

function argOf(src: string, cmd: string): string {
  const m = new RegExp(`\\\\${cmd}\\s*(?:\\[[^\\]]*\\])?\\s*\\{`).exec(src);
  if (!m) return '';
  const at = m.index + m[0].length - 1;
  const end = closeOf(src, at);
  return end > 0 ? tidy(src.slice(at + 1, end - 1)) : '';
}

function tableOf(body: string, macros: Record<string, string>): HTMLElement {
  const table = el('table', 'v-table');
  const rows = body
    .replace(/\\(?:toprule|midrule|bottomrule|hline|cmidrule(?:\([^)]*\))?\{[^}]*\}|cline\{[^}]*\})/g, '')
    .split(/\\\\(?:\[[^\]]*\])?/)
    .map((r) => r.trim())
    .filter(Boolean);
  rows.forEach((r, i) => {
    const tr = document.createElement('tr');
    for (const cell of r.split(/(?<!\\)&/)) {
      const td = document.createElement(i === 0 ? 'th' : 'td');
      let text = cell.trim();
      const multi = /^\\multicolumn\s*\{(\d+)\}\s*\{[^}]*\}\s*\{([\s\S]*)\}$/.exec(text);
      if (multi) {
        td.colSpan = Number(multi[1]);
        text = multi[2];
      }
      for (const part of text.split(/(\$[^$]+\$)/)) {
        if (/^\$[^$]+\$$/.test(part)) td.append(math(part.slice(1, -1), false, macros));
        else if (part) td.append(tidy(part) || part.trim());
      }
      tr.append(td);
    }
    table.append(tr);
  });
  const wrap = el('div', 'v-table-wrap');
  wrap.append(table);
  return wrap;
}

function parse(src: string, ctx: VisualContext): { setup: { from: number; to: number; make: () => HTMLElement } | null; pieces: Piece[] } {
  const pieces: Piece[] = [];
  const add = (from: number, to: number, deco: Range<Decoration>[], live?: [number, number]) => pieces.push({ from, to, deco, live });
  const macros = macrosOf(src);
  const begin = src.indexOf('\\begin{document}');
  let i = 0;
  let setup: ReturnType<typeof parse>['setup'] = null;
  if (begin >= 0) {
    i = begin + '\\begin{document}'.length;
    const head = src.slice(0, begin);
    const cls = /\\documentclass(?:\[[^\]]*\])?\{([^}]*)\}/.exec(head)?.[1] ?? 'document';
    const packs = (head.match(/\\usepackage/g) ?? []).length;
    setup = {
      from: 0,
      to: i,
      make: () => {
        const n = el('div', 'v-setup', `Document setup: ${cls}, ${packs} package line${packs === 1 ? '' : 's'}. Click to show.`);
        n.dataset.setup = '1';
        return n;
      },
    };
  }
  const lineStart = (p: number) => src.lastIndexOf('\n', p - 1) + 1;
  const lineEnd = (p: number) => {
    const e = src.indexOf('\n', p);
    return e < 0 ? src.length : e;
  };
  /** Whole lines, when nothing else shares them: only then can a block widget stand in. */
  const alone = (a: number, b: number) => !src.slice(lineStart(a), a).trim() && !src.slice(b, lineEnd(b)).trim();
  const lists: { ordered: boolean; n: number }[] = [];
  const cites = new Map((ctx.symbols()?.cites ?? []).map((c) => [c.key, c]));

  while (i < src.length) {
    const ch = src[i];
    if (ch === '%') {
      const e = lineEnd(i);
      add(i, e, [mark(i, e, 'v-comment')], [-1, -1]);
      i = e;
      continue;
    }
    if (ch === '$') {
      const two = src[i + 1] === '$';
      const stop = src.indexOf(two ? '$$' : '$', i + (two ? 2 : 1));
      const end = stop < 0 ? -1 : stop + (two ? 2 : 1);
      if (end > 0 && end - i < 4000 && !/\n\s*\n/.test(src.slice(i, end))) {
        const tex = src.slice(i + (two ? 2 : 1), stop);
        if (tex.trim()) {
          if (two && alone(i, end)) {
            const a = lineStart(i);
            const b = lineEnd(end);
            add(a, b, [block(a, b, `M${tex}`, () => math(tex, true, macros))]);
          } else add(i, end, [inline(i, end, `m${tex}`, () => math(tex, two, macros))]);
        }
        i = end;
        continue;
      }
      i++;
      continue;
    }
    if (ch === '~') {
      add(i, i + 1, [inline(i, i + 1, 'nbsp', () => el('span', '', '\u00a0'))]);
      i++;
      continue;
    }
    if (ch === '-' && src[i + 1] === '-') {
      const n = src[i + 2] === '-' ? 3 : 2;
      add(i, i + n, [inline(i, i + n, `dash${n}`, () => el('span', '', n === 3 ? '\u2014' : '\u2013'))]);
      i += n;
      continue;
    }
    if (ch === '`' || (ch === "'" && src[i + 1] === "'")) {
      const n = src[i + 1] === ch ? 2 : 1;
      const q = ch === '`' ? (n === 2 ? '\u201c' : '\u2018') : '\u201d';
      add(i, i + n, [inline(i, i + n, q, () => el('span', '', q))]);
      i += n;
      continue;
    }
    if (ch !== '\\') {
      i++;
      continue;
    }
    if (src[i + 1] === '(' || src[i + 1] === '[') {
      const wide = src[i + 1] === '[';
      const stop = src.indexOf(wide ? '\\]' : '\\)', i + 2);
      if (stop > 0 && stop - i < 4000) {
        const tex = src.slice(i + 2, stop);
        const end = stop + 2;
        if (wide && alone(i, end)) add(lineStart(i), lineEnd(end), [block(lineStart(i), lineEnd(end), `M${tex}`, () => math(tex, true, macros))]);
        else add(i, end, [inline(i, end, `m${tex}`, () => math(tex, wide, macros))]);
        i = end;
        continue;
      }
    }
    const esc = /^\\([%&_#$ ])/.exec(src.slice(i, i + 2));
    if (esc) {
      add(i, i + 1, [hide(i, i + 1)], [i, i + 2]);
      i += 2;
      continue;
    }
    const m = /^\\([A-Za-z]+)\*?/.exec(src.slice(i, i + 40));
    if (!m) {
      i += 2;
      continue;
    }
    const cmd = m[1];
    let at = i + m[0].length;
    let opt = '';
    if (src[at] === '[') {
      const e = closeOf(src, at);
      if (e > 0) {
        opt = src.slice(at + 1, e - 1);
        at = e;
      }
    }
    const end = src[at] === '{' ? closeOf(src, at) : -1;
    const arg = end > 0 ? src.slice(at + 1, end - 1) : '';

    if (HEAD[cmd] && end > 0) {
      const a = lineStart(i);
      const deco = [Decoration.line({ class: `v-h v-h${HEAD[cmd]}` }).range(a), hide(i, at + 1), hide(end - 1, end)];
      add(i, end, deco, [a, lineEnd(end)]);
      i = at + 1;
    } else if (STYLE[cmd] && end > 0) {
      add(i, end, [hide(i, at + 1), ...(arg ? [mark(at + 1, end - 1, STYLE[cmd])] : []), hide(end - 1, end)]);
      i = at + 1;
    } else if (/cite/i.test(cmd) && cmd !== 'nocite' && end > 0) {
      const label = arg
        .split(',')
        .map((k) => k.trim())
        .map((k) => {
          const c = cites.get(k);
          return c ? `${c.authors || k} ${c.year}`.trim() : `${k}?`;
        })
        .join('; ');
      add(i, end, [
        inline(i, end, `c${label}${opt}`, () => el('span', `v-chip${label.includes('?') ? ' v-missing' : ''}`, `[${label}${opt ? `, ${tidy(opt)}` : ''}]`)),
      ]);
      i = end;
    } else if (/^(ref|eqref|cref|Cref|autoref|pageref|nameref)$/.test(cmd) && end > 0) {
      add(i, end, [inline(i, end, `r${cmd}${arg}`, () => el('span', 'v-chip v-ref', cmd === 'eqref' ? `(${arg})` : arg))]);
      i = end;
    } else if (cmd === 'label' && end > 0) {
      add(i, end, [inline(i, end, `l${arg}`, () => el('span', 'v-chip v-label', arg))]);
      i = end;
    } else if (cmd === 'maketitle') {
      const title = argOf(src, 'title');
      const author = argOf(src, 'author');
      const date = argOf(src, 'date');
      const a = lineStart(i);
      const b = lineEnd(i);
      if (alone(i, i + m[0].length))
        add(a, b, [
          block(a, b, `t${title}${author}${date}`, () => {
            const n = el('div', 'v-title');
            n.append(el('div', 'v-title-main', title || 'Untitled'), el('div', 'v-title-by', [author, date].filter(Boolean).join(' · ')));
            return n;
          }),
        ]);
      i += m[0].length;
    } else if (cmd === 'item') {
      const l = lists[lists.length - 1];
      if (l && end < 0) {
        l.n++;
        const dot = opt ? tidy(opt) : l.ordered ? `${l.n}.` : ['•', '◦', '▪'][(lists.length - 1) % 3];
        const e = at + (/[ \t]/.test(src[at] ?? '') ? 1 : 0);
        add(i, e, [inline(i, e, `i${dot}${lists.length}`, () => el('span', opt ? 'v-item v-b' : 'v-item', dot))], [i, e - 1]);
        const a = lineStart(i);
        add(a, a, [Decoration.line({ class: `v-li v-li${Math.min(lists.length, 4)}` }).range(a)], [-1, -1]);
      }
      i = at;
    } else if (cmd === 'includegraphics' && end > 0) {
      const files = ctx.files();
      const file = files.find((f) => f === arg) ?? files.find((f) => f.replace(/\.\w+$/, '') === arg) ?? files.find((f) => f.endsWith(`/${arg}`));
      add(i, end, [
        inline(i, end, `g${arg}${file}`, () => {
          if (file && /\.(png|jpe?g|gif|webp)$/i.test(file)) {
            const img = el('img', 'v-img') as HTMLImageElement;
            void Promise.resolve(live.file(`/api/projects/${ctx.projectId}/raw?path=${encodeURIComponent(file)}`)).then(
              (src) => {
                img.onload = () => src.startsWith('blob:') && URL.revokeObjectURL(src);
                img.src = src;
              },
              () => {},
            );
            img.alt = arg;
            return img;
          }
          return el('span', `v-chip${file ? '' : ' v-missing'}`, file ? `Figure: ${arg}` : `Missing figure: ${arg}`);
        }),
      ]);
      i = end;
    } else if (cmd === 'caption' && end > 0) {
      add(i, end, [inline(i, at + 1, 'cap', () => el('span', 'v-cap', 'Caption: ')), ...(arg ? [mark(at + 1, end - 1, 'v-caption')] : []), hide(end - 1, end)]);
      i = at + 1;
    } else if ((cmd === 'input' || cmd === 'include') && end > 0) {
      add(i, end, [inline(i, end, `f${arg}`, () => el('span', 'v-chip', `File: ${arg}`))]);
      i = end;
    } else if (cmd === 'begin' && end > 0) {
      const env = arg.replace(/\*$/, '');
      if (new RegExp(`^(${MATH_ENV})$`).test(env)) {
        const close = `\\end{${arg}}`;
        const stop = src.indexOf(close, end);
        if (stop > 0) {
          const inner = src.slice(end, stop);
          const e = stop + close.length;
          const body =
            env === 'align' || env === 'flalign' || env === 'eqnarray' || env === 'alignat'
              ? `\\begin{aligned}${env === 'alignat' ? inner.replace(/^\{\d+\}/, '') : inner}\\end{aligned}`
              : env === 'gather' || env === 'multline'
                ? `\\begin{gathered}${inner}\\end{gathered}`
                : inner;
          if (alone(i, e)) add(lineStart(i), lineEnd(e), [block(lineStart(i), lineEnd(e), `M${body}`, () => math(body, true, macros))]);
          i = e;
          continue;
        }
      }
      if (/^(verbatim|lstlisting|minted|tikzpicture|comment|algorithm|thebibliography)$/.test(env)) {
        const stop = src.indexOf(`\\end{${arg}}`, end);
        const e = stop < 0 ? end : stop + arg.length + 6;
        add(i, e, [mark(i, e, 'v-code')], [-1, -1]);
        i = e;
        continue;
      }
      if (/^(tabular|tabularx|longtable)$/.test(env)) {
        let p = end;
        if (src[p] === '[') p = closeOf(src, p);
        while (p > 0 && src[p] === '{') p = closeOf(src, p);
        const close = `\\end{${arg}}`;
        const stop = p > 0 ? src.indexOf(close, p) : -1;
        if (stop > 0 && !/\\begin\{tabular/.test(src.slice(p, stop))) {
          const body = src.slice(p, stop);
          const e = stop + close.length;
          if (alone(i, e)) add(lineStart(i), lineEnd(e), [block(lineStart(i), lineEnd(e), `T${body}`, () => tableOf(body, macros))]);
          i = e;
          continue;
        }
      }
      if (env === 'itemize' || env === 'enumerate' || env === 'description') lists.push({ ordered: env === 'enumerate', n: 0 });
      let e = end;
      let extra = '';
      if (src[e] === '[') {
        const k = closeOf(src, e);
        if (k > 0) {
          extra = src.slice(e + 1, k - 1);
          e = k;
        }
      }
      const name = lists.length && /^(itemize|enumerate|description)$/.test(env) ? '' : (NAMED[env] ?? env);
      const shown = NAMED[env] && extra ? `${name} (${tidy(extra)})` : name;
      if (alone(i, e))
        add(lineStart(i), lineEnd(e), [block(lineStart(i), lineEnd(e), `b${env}${shown}`, () => el('div', NAMED[env] ? 'v-env v-named' : 'v-env', shown))]);
      i = e;
    } else if (cmd === 'end' && end > 0) {
      if (/^(itemize|enumerate|description)$/.test(arg)) lists.pop();
      if (arg === 'document') break;
      if (alone(i, end)) add(lineStart(i), lineEnd(end), [block(lineStart(i), lineEnd(end), `e${arg}`, () => el('div', 'v-env v-env-end'))]);
      i = end;
    } else if (
      /^(centering|noindent|newpage|clearpage|smallskip|medskip|bigskip|tableofcontents|bibliographystyle|bibliography|printbibliography|appendix)$/.test(cmd)
    ) {
      const e = end > 0 ? end : i + m[0].length;
      const names: Record<string, string> = {
        tableofcontents: 'Table of contents',
        bibliography: `Bibliography from ${arg}`,
        printbibliography: 'Bibliography',
        newpage: 'New page',
        clearpage: 'New page',
        appendix: 'Appendix',
      };
      if (alone(i, e))
        add(lineStart(i), lineEnd(e), [
          block(lineStart(i), lineEnd(e), `x${cmd}${arg}`, () => el('div', names[cmd] ? 'v-env v-auto' : 'v-env v-env-end', names[cmd] ?? '')),
        ]);
      i = e;
    } else i = end > 0 ? at + 1 : i + m[0].length;
  }
  return { setup, pieces };
}

export function visualMode(ctx: VisualContext): Extension {
  type State = ReturnType<typeof parse> & { open: boolean; deco: DecorationSet };
  const draw = (s: Omit<State, 'deco'>, state: EditorState): DecorationSet => {
    const out: Range<Decoration>[] = [];
    const sel = state.selection.ranges;
    let from = 0;
    if (s.setup) {
      if (!s.open) {
        out.push(block(0, state.doc.lineAt(s.setup.to).to, `setup${s.setup.to}`, s.setup.make));
        from = state.doc.lineAt(s.setup.to).to;
      } else {
        const make = () => {
          const n = el('div', 'v-setup', 'Hide document setup');
          n.dataset.setup = '1';
          return n;
        };
        out.push(Decoration.widget({ widget: new Box('hide', make), block: true, side: -1 }).range(0));
      }
    }
    let after = 0;
    for (const p of s.pieces) {
      if (p.from < from || (p.from < after && p.deco.some((d) => d.value.spec.widget))) continue;
      const [a, b] = p.live ?? [p.from, p.to];
      if (state.readOnly || !sel.some((r) => r.from <= b && r.to >= a)) {
        out.push(...p.deco);
        if (p.deco.some((d) => d.value.spec.block)) after = p.to;
      }
    }
    return Decoration.set(out, true);
  };
  const field = StateField.define<State>({
    create(state) {
      const s = { ...parse(state.doc.toString(), ctx), open: false };
      return { ...s, deco: draw(s, state) };
    },
    update(v, tr) {
      const flip = tr.effects.some((e) => e.is(toggleSetup));
      if (!tr.docChanged && !tr.selection && !flip) return v;
      const s = { ...(tr.docChanged ? parse(tr.state.doc.toString(), ctx) : { setup: v.setup, pieces: v.pieces }), open: flip ? !v.open : v.open };
      return { ...s, deco: draw(s, tr.state) };
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
  });
  // Keep the cursor out of the folded setup, or typing would change it unseen.
  const guard = EditorView.updateListener.of((u) => {
    const s = u.state.field(field);
    if (s.setup && !s.open && u.state.selection.main.head < s.setup.to && (u.selectionSet || u.startState.field(field, false)?.open)) {
      const at = Math.min(u.state.doc.length, u.state.doc.lineAt(s.setup.to).to + 1);
      queueMicrotask(() => u.view.dispatch({ selection: EditorSelection.cursor(at) }));
    }
  });
  return [field, guard, EditorView.editorAttributes.of({ class: 'cm-visual' })];
}
