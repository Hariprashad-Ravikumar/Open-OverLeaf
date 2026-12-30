import { EditorSelection, Prec, StateEffect, StateField, type EditorState, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, keymap, WidgetType, type DecorationSet } from '@codemirror/view';
import { live } from '../live';
import { closeOf } from '../../../shared/latex';
import { el, math, STYLE, tidy } from './render';
import { readTable } from './table';
import { TableGrid } from './tablegrid';
import { allMacros, gridHost, leaveTable, type TableTools } from './tablehost';

/**
 * The visual editor. The document stays LaTeX and everyone still edits the same text; this only
 * changes how it looks. Whatever the cursor is in shows its source, so nothing is hidden for good.
 */
export interface VisualContext extends TableTools {
  projectId: string;
  files: () => string[];
}

interface Piece {
  from: number;
  to: number;
  /** Shows as source while the cursor is between these. Defaults to from and to. */
  live?: [number, number];
  deco: Range<Decoration>[];
  table?: boolean;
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

const grids = new WeakMap<HTMLElement, TableGrid>();
const inUse = new WeakMap<EditorView, TableGrid>();
/** A table that can be typed in. The same grid stays on the page while its source changes. */
class TableBox extends WidgetType {
  constructor(
    readonly nth: number,
    readonly text: string,
    readonly macros: string,
    readonly alone: boolean,
    readonly tools: TableTools,
  ) {
    super();
  }
  eq(o: TableBox) {
    return o.text === this.text && o.macros === this.macros && o.alone === this.alone;
  }
  toDOM(view: EditorView) {
    // The editor may draw a table anew when lines around it move, as when its caption goes to the other side.
    // Someone working in the grid keeps the one they have.
    const mine = inUse.get(view);
    if (mine?.dom.classList.contains('active') && mine.source === this.text && view.state.doc.toString().split(this.text).length === 2) return mine.dom;
    const range = () => {
      try {
        const at = view.posAtDOM(grid.dom);
        const t = readTable(view.state.doc.toString(), at);
        return t && { at, from: t.from, to: t.to };
      } catch {
        return null;
      }
    };
    const grid: TableGrid = new TableGrid(
      gridHost(view, () => range()?.at ?? null, this.tools, {
        leave(after) {
          const r = range();
          if (r) leaveTable(view, r.from, r.to, after);
        },
        code() {
          const r = range();
          if (!r) return;
          view.dispatch({ selection: EditorSelection.cursor(r.from + 1), scrollIntoView: true });
          view.focus();
        },
      }),
      this.text,
    );
    grid.dom.addEventListener('focusin', () => inUse.set(view, grid));
    if (!this.alone) grid.dom.classList.add('tg-inline');
    grids.set(grid.dom, grid);
    return grid.dom;
  }
  updateDOM(dom: HTMLElement, _view: EditorView, from: TableBox) {
    return from.nth === this.nth && from.alone === this.alone && !!grids.get(dom)?.update(this.text);
  }
  destroy(dom: HTMLElement) {
    queueMicrotask(() => !dom.isConnected && grids.get(dom)?.destroy());
  }
  ignoreEvent() {
    return true;
  }
}

const inline = (from: number, to: number, key: string, make: () => HTMLElement) => Decoration.replace({ widget: new Box(key, make) }).range(from, to);
const block = (from: number, to: number, key: string, make: () => HTMLElement) =>
  Decoration.replace({ widget: new Box(key, make, true), block: true }).range(from, to);
const hide = (from: number, to: number) => Decoration.replace({}).range(from, to);
const mark = (from: number, to: number, cls: string) => Decoration.mark({ class: cls }).range(from, to);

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
const HEAD: Record<string, number> = { part: 1, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5 };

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
  const macros = allMacros(src, ctx.symbols());
  let tables = 0;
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
      if (/^(tabular\*?|tabularx)$/.test(arg)) {
        const t = readTable(src, i);
        if (t?.from === i) {
          const own = alone(i, t.to);
          const [a, b] = own ? [lineStart(i), lineEnd(t.to)] : [i, t.to];
          const widget = new TableBox(tables++, src.slice(i, t.to), JSON.stringify(macros), own, ctx);
          pieces.push({ from: a, to: b, deco: [Decoration.replace({ widget, block: own }).range(a, b)], live: [a + 1, b - 1], table: true });
          i = t.to;
          continue;
        }
        // A table that can't be read for sure shows its code.
        const stop = src.indexOf(`\\end{${arg}}`, end);
        i = stop < 0 ? end : stop + arg.length + 6;
        continue;
      }
      if (env === 'longtable') {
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
  /** From the text into a table with the arrow keys, as if its rows were lines. */
  const into = (key: 'up' | 'down' | 'left' | 'right') => (view: EditorView) => {
    const { main } = view.state.selection;
    if (!main.empty) return false;
    const line = view.state.doc.lineAt(main.head);
    const ahead = key === 'down' || key === 'right';
    if (key === 'left' || key === 'right') {
      if (main.head !== (ahead ? line.to : line.from)) return false;
    } else {
      // A long line can have more of itself above or below.
      const next = view.moveVertically(main, ahead).head;
      if (next !== main.head && next >= line.from && next <= line.to) return false;
    }
    const edge = ahead ? line.to + 1 : line.from - 1;
    const piece = view.state.field(field).pieces.find((p) => p.table && (ahead ? p.from : p.to) === edge);
    if (!piece) return false;
    const dom = [...view.contentDOM.querySelectorAll<HTMLElement>('.tg')].find((d) => view.posAtDOM(d) === piece.from);
    const grid = dom && grids.get(dom);
    if (!grid) return false;
    grid.enter(ahead ? 0 : -1, key === 'left' ? -1 : 0);
    return true;
  };
  const arrows = Prec.high(
    keymap.of([
      { key: 'ArrowDown', run: into('down') },
      { key: 'ArrowUp', run: into('up') },
      { key: 'ArrowRight', run: into('right') },
      { key: 'ArrowLeft', run: into('left') },
    ]),
  );
  // Suggestions and comments change without the text changing.
  const marks = EditorView.updateListener.of((u) => {
    if (u.docChanged || !u.transactions.some((t) => t.effects.length)) return;
    for (const dom of u.view.contentDOM.querySelectorAll<HTMLElement>('.tg')) grids.get(dom)?.showMarks();
  });
  return [field, guard, arrows, marks, EditorView.editorAttributes.of({ class: 'cm-visual' })];
}
