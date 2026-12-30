import { ChangeSet } from '@codemirror/state';
import { change, type TextChange } from '../../../shared/latex';
import { rowsOf, texOf } from './paste';
import { el, rich } from './render';
import {
  addColumn,
  addRow,
  cellAt,
  cellText,
  deleteColumn,
  deleteRow,
  frameOf,
  linesOf,
  merge,
  moveColumn,
  moveRow,
  readTable,
  setAlign,
  setCaption,
  setCell,
  setLabel,
  setLines,
  split,
  type Align,
  type Cell,
  type Edit,
  type Lines,
  type Place,
  type Table,
} from './table';

/** A table as cells that can be typed in. It draws the source, and every edit goes back into the source. */
export interface GridHost {
  /** The text now, and where in it the table's \\begin is. Null when it is gone. */
  read(): { src: string; at: number } | null;
  /** Makes the changes. `step` makes them an undo step of their own. */
  change(changes: TextChange[], step: boolean): void;
  readOnly(): boolean;
  undo(): void;
  redo(): void;
  say(text: string): void;
  /** The changes that load a package, or none when it is there already. */
  load(pkg: string): TextChange[];
  /** Renames a label where it is used too. Without it, only the label here changes. */
  rename?(from: string, to: string): void;
  /** Back to the text around the table. */
  leave(after: boolean): void;
  /** Shows the source of the table. */
  code?(): void;
  /** A color for text that waits as a suggestion, and whether someone commented on it. */
  marks?(from: number, to: number): { who?: string; comment?: boolean };
  macros(): Record<string, string>;
}

const SHAPES: Record<string, string> = {
  rowAbove: 'M4 12h16v7H4zM12 3v6M9 6h6',
  rowBelow: 'M4 5h16v7H4zM12 15v6M9 18h6',
  rowGone: 'M4 8h16v8H4zM9 10l6 4M15 10l-6 4',
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  colLeft: 'M12 4v16h7V4zM3 12h6M6 9v6',
  colRight: 'M5 4v16h7V4zM15 12h6M18 9v6',
  colGone: 'M8 4v16h8V4zM10 9l4 6M14 9l-4 6',
  left: 'M19 12H5M11 6l-6 6 6 6',
  right: 'M5 12h14M13 6l6 6-6 6',
  alignLeft: 'M4 6h16M4 12h10M4 18h13',
  alignCenter: 'M4 6h16M7 12h10M6 18h12',
  alignRight: 'M4 6h16M10 12h10M7 18h13',
  merge: 'M3 6h18v12H3zM7 12h3M17 12h-3M9 10l2 2-2 2M15 10l-2 2 2 2',
  split: 'M3 6h18v12H3zM12 6v12',
};
function shape(name: string): SVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [k, v] of Object.entries({
    viewBox: '0 0 24 24',
    width: '16',
    height: '16',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.7',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  }))
    svg.setAttribute(k, v);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', SHAPES[name]);
  svg.append(path);
  return svg;
}

/** Text that someone stopped typing for this long goes into the source. */
const PAUSE = 600;
interface Draft {
  r: number;
  c: number;
  box: HTMLTextAreaElement;
  /** What the cell held before it was opened, for Escape. */
  before: string;
  /** What the source holds now. */
  saved: string;
  timer: number;
}

export class TableGrid {
  readonly dom = el('div', 'tg');
  private body = document.createElement('tbody');
  private note = el('div', 'tg-note');
  private bar = el('div', 'tg-bar');
  private controls: { update: (t: Table, cell: Cell | null) => void }[] = [];
  private table: Table | null = null;
  private src = '';
  private at = { r: 0, c: 0 };
  private draft: Draft | null = null;
  private busy = false;

  constructor(
    private host: GridHost,
    source: string,
    private opts: { window?: boolean } = {},
  ) {
    if (opts.window) this.dom.classList.add('tg-window');
    const table = el('table', 'tg-table');
    table.setAttribute('role', 'grid');
    table.setAttribute('aria-label', 'Table');
    if (host.readOnly()) table.setAttribute('aria-readonly', 'true');
    table.append(this.body);
    const wrap = el('div', 'tg-scroll');
    wrap.append(table);
    this.note.setAttribute('role', 'alert');
    this.note.hidden = true;
    if (!host.readOnly()) {
      this.buildBar();
      this.dom.append(this.bar);
    }
    this.dom.append(wrap, this.note);
    this.body.addEventListener('mousedown', (e) => this.onMouse(e));
    this.body.addEventListener('keydown', (e) => this.onKey(e));
    this.body.addEventListener('paste', (e) => this.onPaste(e));
    this.body.addEventListener('focusin', (e) => {
      const td = (e.target as Element).closest('td');
      if (td && !this.busy) this.moveTo(Number(td.dataset.r), Number(td.dataset.c));
    });
    this.dom.addEventListener('focusin', () => this.wake(true));
    this.dom.addEventListener('focusout', () => {
      if (this.busy) return;
      setTimeout(() => {
        // Another program came to the front, and the cell is still open when the person comes back.
        if (this.dom.contains(document.activeElement)) return void (this.draft && this.save(this.draft, true));
        if (!this.finish() && this.draft) this.host.say(`A cell of the table is not saved yet. ${this.note.textContent}`);
        this.wake(false);
      }, 0);
    });
    this.update(source);
  }

  /** Draws a newer version of the source. False when it can't be read as a table any more. */
  update(source: string): boolean {
    const t = readTable(source, 0);
    if (!t) return false;
    const old = this.table;
    const oldSrc = this.src;
    this.table = t;
    this.src = source;
    this.busy = true;
    const focused = this.body.contains(document.activeElement) && !this.draft;
    const same = old && old.rows.length === t.rows.length && old.width === t.width && old.rows.every((r, i) => shapeOf(r.cells) === shapeOf(t.rows[i].cells));
    if (this.draft && !same) this.followDraft(old!, oldSrc);
    this.at = { r: Math.min(this.at.r, t.rows.length - 1), c: Math.min(this.at.c, t.width - 1) };
    if (!same) this.build(t);
    this.paint(t);
    if (this.draft) this.showDraft();
    else if (focused) this.cell(this.at.r, this.at.c)?.focus({ preventScroll: true });
    this.busy = false;
    // The editor may still be drawing, and only after that knows where things are.
    queueMicrotask(() => {
      if (!this.dom.isConnected) return;
      this.showMarks();
      if (this.dom.classList.contains('active')) this.refresh();
    });
    return true;
  }

  /** Colors the cells that hold suggestions and comments. */
  showMarks() {
    const now = this.table && this.host.marks && this.host.read();
    if (!now) return;
    for (const td of this.body.querySelectorAll('td')) {
      const cell = cellAt(this.table!, Number(td.dataset.r), Number(td.dataset.c));
      const mark = cell && cell.to > cell.from ? this.host.marks!(now.at + cell.from, now.at + cell.to) : {};
      td.classList.toggle('tg-suggested', !!mark.who);
      td.classList.toggle('tg-commented', !!mark.comment);
      if (mark.who) td.style.setProperty('--who', mark.who);
      td.title = [mark.who && 'Has a suggestion', mark.comment && 'Has a comment'].filter(Boolean).join('. ');
    }
  }

  get source() {
    return this.src;
  }

  /** Puts the cursor in a cell. Negative numbers count from the end. */
  enter(r: number, c: number, edit = false) {
    const t = this.table!;
    this.moveTo(r < 0 ? t.rows.length + r : r, c < 0 ? t.width + c : c);
    if (edit && !this.host.readOnly()) this.open(true);
    else this.cell(this.at.r, this.at.c)?.focus();
  }

  destroy() {
    clearTimeout(this.draft?.timer);
    this.draft = null;
  }

  // -------------------------------------------------------------- drawing
  private cell(r: number, c: number): HTMLTableCellElement | null {
    const cell = this.table && cellAt(this.table, r, c);
    return this.body.querySelector(`td[data-r="${r}"][data-c="${cell ? cell.col : c}"]`);
  }

  private build(t: Table) {
    this.body.replaceChildren(
      ...t.rows.map((row, r) => {
        const tr = document.createElement('tr');
        const add = (c: number, span: number) => {
          const td = document.createElement('td');
          td.setAttribute('role', 'gridcell');
          td.dataset.r = String(r);
          td.dataset.c = String(c);
          if (span > 1) td.colSpan = span;
          td.tabIndex = -1;
          tr.append(td);
        };
        for (const cell of row.cells) add(cell.col, cell.span);
        const last = row.cells[row.cells.length - 1];
        for (let c = last.col + last.span; c < t.width; c++) add(c, 1);
        return tr;
      }),
    );
  }

  private paint(t: Table) {
    const lines = linesOf(t);
    this.dom.dataset.lines = lines;
    const macros = this.host.macros();
    const known = JSON.stringify(macros);
    const heavy = (g: number) => t.rules[g].some((x) => /^(toprule|bottomrule|specialrule)$/.test(x.name));
    const ruled = (g: number) => t.rules[g].some((x) => /^(hline|midrule|toprule|bottomrule|specialrule|firsthline|lasthline)$/.test(x.name));
    const partial = (g: number, c: number) =>
      t.rules[g].some((x) => {
        const m = /^(?:cmidrule|cline)/.test(x.name) && /\{\s*(\d+)\s*-\s*(\d+)\s*\}$/.exec(x.text);
        return m && c + 1 >= Number(m[1]) && c + 1 <= Number(m[2]);
      });
    for (const td of this.body.querySelectorAll('td')) {
      const [r, c] = [Number(td.dataset.r), Number(td.dataset.c)];
      const cell = cellAt(t, r, c);
      const last = r === t.rows.length - 1;
      const right = c + (cell?.span ?? 1);
      const merged = cell?.merged ? this.src.slice(cell.merged.spec.from, cell.merged.spec.to) : null;
      const letter = merged && /[lcr]/.exec(merged)?.[0];
      const align = letter ? { l: 'left', c: 'center', r: 'right' }[letter] : (t.columns?.[c]?.align ?? 'left');
      td.className = [
        'tg-cell',
        `tg-${align}`,
        ruled(r) && (heavy(r) ? 'tg-t2' : 'tg-t'),
        last && ruled(r + 1) && (heavy(r + 1) ? 'tg-b2' : 'tg-b'),
        partial(r, c) && 'tg-t',
        last && partial(r + 1, c) && 'tg-b',
        (merged ? /^\s*\|/.test(merged) : c === 0 && t.bars[0]) && 'tg-l',
        (merged ? /\|\s*$/.test(merged) : t.bars[right]) && 'tg-r',
        td.classList.contains('tg-suggested') && 'tg-suggested',
        td.classList.contains('tg-commented') && 'tg-commented',
      ]
        .filter(Boolean)
        .join(' ');
      const text = cell?.text ?? '';
      const key = `${known}\n${text}`;
      if (this.draft && this.draft.r === r && this.draft.c === c) continue;
      if (drawn.get(td) !== key || td.querySelector('textarea')) {
        td.replaceChildren(...rich(text, macros));
        drawn.set(td, key);
      }
    }
    this.mark();
  }

  private mark() {
    for (const td of this.body.querySelectorAll('td')) {
      const here = td === this.cell(this.at.r, this.at.c);
      td.tabIndex = here ? 0 : -1;
      td.setAttribute('aria-selected', String(here && this.dom.classList.contains('active')));
    }
  }

  private wake(on: boolean) {
    if (this.dom.classList.contains('active') === on) return;
    this.dom.classList.toggle('active', on);
    this.mark();
    if (on) this.refresh();
    // The buttons go below the table when there is no room above it.
    if (on && !this.opts.window) {
      const top = this.dom.closest('.cm-scroller')?.getBoundingClientRect().top ?? 0;
      this.dom.classList.toggle('tg-low', this.dom.getBoundingClientRect().top - this.bar.offsetHeight - 8 < top);
    }
  }

  private moveTo(r: number, c: number) {
    if (r === this.at.r && c === this.at.c) return;
    this.at = { r, c };
    this.mark();
    this.refresh();
  }

  // -------------------------------------------------------------- typing in a cell
  private open(all: boolean, start?: string) {
    if (this.host.readOnly()) return;
    const { r, c } = this.at;
    if (this.draft?.r === r && this.draft.c === c) return;
    if (!this.finish()) return;
    const text = this.table && (cellAt(this.table, r, c)?.text ?? '');
    if (text === null) return;
    const box = document.createElement('textarea');
    box.className = 'tg-edit';
    box.spellcheck = true;
    box.value = start ?? text;
    box.setAttribute('aria-label', `Row ${r + 1}, column ${c + 1}`);
    this.draft = { r, c: cellAt(this.table!, r, c)?.col ?? c, box, before: text, saved: text, timer: 0 };
    this.showDraft();
    if (all && start === undefined) box.select();
    else box.setSelectionRange(box.value.length, box.value.length);
    if (start !== undefined) this.typed();
    box.addEventListener('input', () => this.typed());
  }

  private showDraft() {
    const d = this.draft!;
    const td = this.cell(d.r, d.c);
    if (!td) return;
    const { selectionStart: a, selectionEnd: b } = d.box;
    const busy = this.busy;
    this.busy = true;
    if (d.box.parentElement !== td) td.replaceChildren(d.box);
    drawn.delete(td);
    if (document.activeElement !== d.box) {
      d.box.focus({ preventScroll: true });
      d.box.setSelectionRange(a, b);
    }
    this.busy = busy;
    this.fit(d.box);
  }

  private fit(box: HTMLTextAreaElement) {
    const lines = box.value.split('\n');
    box.rows = lines.length;
    box.cols = Math.min(60, Math.max(4, ...lines.map((l) => l.length + 1)));
  }

  private typed() {
    const d = this.draft!;
    this.fit(d.box);
    this.complain('');
    clearTimeout(d.timer);
    d.timer = window.setTimeout(() => this.draft === d && this.save(d, true), PAUSE);
  }

  private complain(why: string) {
    this.note.textContent = why;
    this.note.hidden = !why;
    this.draft?.box.setAttribute('aria-invalid', String(!!why));
  }

  /** Writes what was typed into the source. False when it can't stand in a cell. */
  private save(d: Draft, quiet = false): boolean {
    clearTimeout(d.timer);
    if (d.box.value.trim() === d.saved) return true;
    const ok = cellText(d.box.value, d.c === 0);
    if ('why' in ok) {
      // Half-typed math is wrong most of the time, so only leaving the cell says so.
      if (!quiet) this.complain(ok.why);
      return false;
    }
    d.saved = ok.text;
    if (d.box.value.trim() !== ok.text && !quiet) d.box.value = ok.text;
    this.edit((src, t) => setCell(src, t, d.r, d.c, ok.text), false);
    return true;
  }

  /** Closes the open cell. False when its text has a mistake that has to be fixed first. */
  private finish(): boolean {
    const d = this.draft;
    if (!d) return true;
    if (!this.save(d)) return false;
    this.close();
    return true;
  }

  private close() {
    const d = this.draft!;
    clearTimeout(d.timer);
    this.draft = null;
    this.complain('');
    const focus = document.activeElement === d.box;
    this.busy = true;
    if (this.table) this.paint(this.table);
    if (focus) this.cell(this.at.r, this.at.c)?.focus({ preventScroll: true });
    this.busy = false;
  }

  /** Someone else added or removed rows around the open cell: it goes along with its own row. */
  private followDraft(old: Table, oldSrc: string) {
    const d = this.draft!;
    const t = this.table!;
    const words = (src: string, cells: Cell[], skip: number) =>
      cells
        .filter((x) => x.col !== skip)
        .map((x) => src.slice(x.from, x.to))
        .join('\n');
    const mine = old.rows[d.r] ? words(oldSrc, old.rows[d.r].cells, d.c) : '';
    const fits = (r: number) => t.rows[r] && words(this.src, t.rows[r].cells, d.c) === mine && (cellAt(t, r, d.c)?.text ?? '') === d.saved;
    if (!fits(d.r)) {
      const near = t.rows.map((_, r) => r).filter(fits);
      if (near.length) d.r = near.reduce((a, b) => (Math.abs(b - d.r) < Math.abs(a - d.r) ? b : a));
    }
    if (!t.rows[d.r] || d.c >= t.width) {
      clearTimeout(d.timer);
      this.draft = null;
      this.host.say('Someone removed the cell you were typing in.');
    } else this.at = { r: d.r, c: d.c };
  }

  // -------------------------------------------------------------- mouse and keys
  private onMouse(e: MouseEvent) {
    const td = (e.target as Element).closest('td');
    if (!td || (e.target as Element).tagName === 'TEXTAREA' || e.button) return;
    e.preventDefault();
    const [r, c] = [Number(td.dataset.r), Number(td.dataset.c)];
    if (this.draft && !this.finish()) return;
    this.moveTo(r, c);
    if (this.host.readOnly()) this.cell(r, c)?.focus();
    else this.open(false);
  }

  private step(dr: number, dc: number, edit: boolean) {
    const t = this.table!;
    const cell = cellAt(t, this.at.r, this.at.c);
    const r = this.at.r + dr;
    const c = dc > 0 ? (cell ? cell.col + cell.span : this.at.c + 1) : dc < 0 ? (cell?.col ?? this.at.c) - 1 : this.at.c;
    if (r < 0 || r >= t.rows.length) return void (this.finish() && this.host.leave(r > 0));
    if (c < 0 || c >= t.width || !this.finish()) return;
    this.moveTo(r, cellAt(t, r, c)?.col ?? c);
    if (edit) this.open(true);
    else this.cell(this.at.r, this.at.c)?.focus();
  }

  /** The next cell, and a new row after the last one. */
  private tab(back: boolean) {
    if (!this.finish()) return;
    const t = this.table!;
    const cell = cellAt(t, this.at.r, this.at.c);
    let { r } = this.at;
    let c = back ? (cell?.col ?? this.at.c) - 1 : cell ? cell.col + cell.span : this.at.c + 1;
    if (c >= t.width) [r, c] = [r + 1, 0];
    if (c < 0) [r, c] = [r - 1, t.width - 1];
    if (r < 0) return this.host.leave(false);
    if (r >= t.rows.length) this.edit((src, x) => addRow(src, x, x.rows.length - 1, 'below'), true);
    this.moveTo(r, cellAt(this.table!, r, c)?.col ?? c);
    this.open(true);
  }

  private onKey(e: KeyboardEvent) {
    if (e.isComposing) return;
    const d = this.draft;
    const mod = e.ctrlKey || e.metaKey;
    const done = () => (e.preventDefault(), e.stopPropagation());
    const arrow = ({ ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] } as Record<string, [number, number]>)[e.key];
    if (d) {
      const { selectionStart: a, selectionEnd: b, value } = d.box;
      if (e.key === 'Tab') (done(), this.tab(e.shiftKey));
      else if (e.key === 'Enter' && !mod && !e.shiftKey) (done(), this.finish());
      else if (e.key === 'Enter' && mod) this.save(d);
      else if (e.key === 'Escape') {
        done();
        d.box.value = d.before;
        this.finish();
      } else if (arrow && !e.shiftKey && !mod && !e.altKey && a === b) {
        const edge =
          arrow[1] < 0 ? a === 0 : arrow[1] > 0 ? a === value.length : arrow[0] < 0 ? !value.slice(0, a).includes('\n') : !value.slice(a).includes('\n');
        if (edge) (done(), this.step(...arrow, true));
      }
      return;
    }
    const key = e.key.toLowerCase();
    if (arrow && !mod && !e.altKey && !e.shiftKey) (done(), this.step(...arrow, false));
    else if (e.key === 'Home') (done(), this.enter(this.at.r, 0));
    else if (e.key === 'End') (done(), this.enter(this.at.r, -1));
    else if (e.key === 'Escape') {
      // In a window, Escape closes the window.
      if (!this.opts.window) (done(), this.host.leave(true));
    } else if (mod && key === 'z') (done(), e.shiftKey ? this.host.redo() : this.host.undo());
    else if (mod && key === 'y') (done(), this.host.redo());
    else if (this.host.readOnly()) return;
    else if (e.key === 'Enter' || e.key === 'F2') !mod && (done(), this.open(false));
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      done();
      this.edit((src, t) => setCell(src, t, this.at.r, this.at.c, ''), true);
    } else if (e.key.length === 1 && !mod && !e.altKey) (done(), this.open(false, e.key));
  }

  /** Cells copied from a spreadsheet fill the cells from here on. */
  private onPaste(e: ClipboardEvent) {
    const clip = e.clipboardData;
    if (!clip || this.host.readOnly()) return;
    const text = clip.getData('text/plain');
    const rows = rowsOf({ html: clip.getData('text/html'), text }, (html) => new DOMParser().parseFromString(html, 'text/html'));
    if (!rows && this.draft) return;
    e.preventDefault();
    if (!rows) {
      const ok = cellText(text, this.at.c === 0);
      if ('why' in ok) return this.host.say(ok.why);
      return this.act((src, t) => setCell(src, t, this.at.r, this.at.c, ok.text));
    }
    if (this.draft) this.draft.box.value = this.draft.saved;
    const { r, c } = this.at;
    this.act((src, t) => {
      const wide = Math.max(...rows.map((x) => x.length));
      if (c + wide > t.width) return `The copied cells need ${c + wide} columns and the table has ${t.width}. Add columns first.`;
      let all = ChangeSet.empty(src.length);
      const add = (out: TextChange[]) => {
        all = all.compose(ChangeSet.of(out, src.length));
        src = change(src, out);
        t = readTable(src, t.from)!;
      };
      while (t.rows.length < r + rows.length) add(addRow(src, t, t.rows.length - 1, 'below'));
      rows.forEach((row, i) => row.forEach((x, j) => add(setCell(src, t, r + i, c + j, texOf(x)))));
      const out: TextChange[] = [];
      all.iterChanges((from, to, _a, _b, text) => out.push({ from, to, insert: text.toString() }));
      return out;
    });
  }

  // -------------------------------------------------------------- edits
  /** Works out an edit on the source as it is this moment, and makes it. */
  private edit(work: (src: string, t: Table) => Edit, step: boolean): boolean {
    const now = this.host.read();
    // The table alone is enough for most edits, and the caption needs what is around it.
    const t = now && readTable(now.src, now.at);
    if (!now || !t || this.host.readOnly()) {
      this.host.say('The table changed in the meantime. Try again.');
      return false;
    }
    const out = work(now.src, t);
    if (typeof out === 'string') {
      this.host.say(out);
      return false;
    }
    if (out.length) this.host.change(out, step);
    return true;
  }

  private act(work: (src: string, t: Table) => Edit, to?: { r?: number; c?: number }) {
    if (!this.finish() || !this.edit(work, true)) return;
    if (to) {
      const t = this.table!;
      const r = Math.max(0, Math.min(this.at.r + (to.r ?? 0), t.rows.length - 1));
      this.moveTo(r, Math.max(0, Math.min(this.at.c + (to.c ?? 0), t.width - 1)));
    }
    this.cell(this.at.r, this.at.c)?.focus({ preventScroll: true });
    this.refresh();
  }

  private refresh() {
    if (!this.table || !this.controls.length) return;
    const cell = cellAt(this.table, this.at.r, this.at.c);
    for (const x of this.controls) x.update(this.table, cell);
  }

  // -------------------------------------------------------------- the bar
  private buildBar() {
    this.bar.setAttribute('role', 'toolbar');
    this.bar.setAttribute('aria-label', 'Table');
    const group = (label: string, ...items: HTMLElement[]) => {
      const box = el('div', 'tg-group');
      box.setAttribute('role', 'group');
      box.setAttribute('aria-label', label);
      box.append(el('span', 'tg-label', label), ...items);
      return box;
    };
    const button = (icon: string, label: string, run: () => void, state?: (t: Table, cell: Cell | null) => { off?: boolean; on?: boolean }) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'icon-btn tg-btn';
      b.title = label;
      b.setAttribute('aria-label', label);
      b.append(shape(icon));
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = run;
      if (state)
        this.controls.push({
          update: (t, cell) => {
            const s = state(t, cell);
            b.disabled = !!s.off;
            if (s.on !== undefined) b.setAttribute('aria-pressed', String(s.on));
            b.classList.toggle('on', !!s.on);
          },
        });
      return b;
    };
    const rows = group(
      'Row',
      button('rowAbove', 'Add a row above', () => this.act((s, t) => addRow(s, t, this.at.r, 'above'))),
      button('rowBelow', 'Add a row below', () => this.act((s, t) => addRow(s, t, this.at.r, 'below'), { r: 1 })),
      button(
        'up',
        'Move the row up',
        () => this.act((s, t) => moveRow(s, t, this.at.r, -1), { r: -1 }),
        () => ({ off: this.at.r === 0 }),
      ),
      button(
        'down',
        'Move the row down',
        () => this.act((s, t) => moveRow(s, t, this.at.r, 1), { r: 1 }),
        (t) => ({ off: this.at.r >= t.rows.length - 1 }),
      ),
      button(
        'rowGone',
        'Delete the row',
        () => this.act((s, t) => deleteRow(s, t, this.at.r)),
        (t) => ({ off: t.rows.length < 2 }),
      ),
    );
    const columns = group(
      'Column',
      button('colLeft', 'Add a column on the left', () => this.act((s, t) => addColumn(s, t, this.at.c))),
      button('colRight', 'Add a column on the right', () => {
        const by = this.table ? (cellAt(this.table, this.at.r, this.at.c)?.span ?? 1) : 1;
        this.act((s, t) => addColumn(s, t, this.at.c + by), { c: by });
      }),
      button(
        'left',
        'Move the column left',
        () => this.act((s, t) => moveColumn(s, t, this.at.c, -1), { c: -1 }),
        () => ({ off: this.at.c === 0 }),
      ),
      button(
        'right',
        'Move the column right',
        () => this.act((s, t) => moveColumn(s, t, this.at.c, 1), { c: 1 }),
        (t) => ({ off: this.at.c >= t.width - 1 }),
      ),
      button(
        'colGone',
        'Delete the column',
        () => this.act((s, t) => deleteColumn(s, t, this.at.c)),
        (t) => ({ off: t.width < 2 }),
      ),
    );
    const aligned = (align: Align, icon: string, label: string) =>
      button(
        icon,
        label,
        () => this.act((s, t) => setAlign(s, t, this.at.r, this.at.c, align)),
        () => ({
          on: !!this.cell(this.at.r, this.at.c)?.classList.contains(`tg-${align}`),
        }),
      );
    const align = group(
      'Align',
      aligned('left', 'alignLeft', 'Align the column left'),
      aligned('center', 'alignCenter', 'Center the column'),
      aligned('right', 'alignRight', 'Align the column right'),
    );
    const cells = group(
      'Cell',
      button(
        'merge',
        'Merge with the cell on the right',
        () => this.act((s, t) => merge(s, t, this.at.r, this.at.c)),
        (t, cell) => ({
          off: !cell || cell.col + cell.span >= t.width,
        }),
      ),
      button(
        'split',
        'Split the merged cell',
        () => this.act((s, t) => split(s, t, this.at.r, this.at.c)),
        (_t, cell) => ({ off: !cell?.merged }),
      ),
    );

    const pick = <T extends string>(label: string, options: [T, string][], run: (v: T) => void, value: (t: Table) => T) => {
      const wrap = el('label', 'tg-pick', label);
      const s = document.createElement('select');
      for (const [v, text] of options) s.add(new Option(text, v));
      s.onchange = () => run(s.value as T);
      wrap.append(s);
      this.controls.push({ update: (t) => (s.value = value(t)) });
      return { wrap, s };
    };
    const lines = pick<Lines>(
      'Lines',
      [
        ['none', 'None'],
        ['all', 'Around every cell'],
        ['booktabs', 'Top, head and bottom'],
        ['custom', 'As in the code'],
      ],
      (v) => {
        if (v === 'custom') return this.refresh();
        this.act((s, t) => {
          const out = setLines(s, t, v);
          return typeof out === 'string' || v !== 'booktabs' ? out : [...this.host.load('booktabs'), ...out];
        });
      },
      (t) => linesOf(t),
    );
    lines.s.options[3].disabled = true;

    const frame = () => {
      const now = this.host.read();
      const t = now && readTable(now.src, now.at);
      return t ? frameOf(now!.src, t) : null;
    };
    const place = pick<Place>(
      'Caption',
      [
        ['above', 'Above'],
        ['below', 'Below'],
        ['none', 'None'],
      ],
      (v) => {
        this.act((s, t) => setCaption(s, t, v));
        if (v !== 'none') caption.focus();
      },
      () => frame()?.place ?? 'none',
    );
    const field = (label: string, hint: string, read: () => string, write: (v: string) => void) => {
      const f = document.createElement('input');
      f.className = 'tg-field';
      f.placeholder = hint;
      f.setAttribute('aria-label', label);
      f.onchange = () => write(f.value.trim());
      f.onkeydown = (e) => {
        if (e.key !== 'Enter' && e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') f.value = read();
        this.cell(this.at.r, this.at.c)?.focus();
      };
      this.controls.push({
        update: () => {
          if (document.activeElement !== f) f.value = read();
        },
      });
      return f;
    };
    const caption = field(
      'Caption',
      'What the table shows',
      () => frame()?.caption?.text ?? '',
      (v) => {
        const ok = cellText(v);
        if ('why' in ok) return this.host.say(ok.why);
        const where = frame()?.place ?? 'none';
        if (ok.text || where !== 'none') this.edit((s, t) => setCaption(s, t, where === 'none' ? 'above' : where, ok.text), true);
        this.refresh();
      },
    );
    caption.classList.add('tg-wide');
    const label = field(
      'Label',
      'tab:name',
      () => frame()?.label?.name ?? '',
      (v) => {
        const was = frame()?.label?.name;
        if (/[{}\\%#~,\s]/.test(v)) this.host.say('A label can have letters, numbers and signs like : - _ in it.');
        else if (was && v && v !== was && this.host.rename) this.host.rename(was, v);
        else if (v !== was) this.edit((s, t) => setLabel(s, t, v), true);
        this.refresh();
      },
    );
    const second = el('div', 'tg-line');
    second.append(lines.wrap, place.wrap, caption, label);
    if (this.host.code) {
      const b = el('button', 'small ghost', 'Show the code') as HTMLButtonElement;
      b.type = 'button';
      b.onclick = () => this.finish() && this.host.code!();
      second.append(b);
    }
    const first = el('div', 'tg-line');
    first.append(rows, columns, align, cells);
    this.bar.append(first, second);
  }
}

const drawn = new WeakMap<Element, string>();
const shapeOf = (cells: Cell[]) => cells.map((c) => `${c.col}+${c.span}`).join();
