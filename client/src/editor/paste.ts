import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

/** Turns what people copy from a spreadsheet, a web page or a screenshot into LaTeX. */

const LIMIT = 5000;

/** The cells of a copied table, or null when the clipboard holds anything else. */
export function rowsOf(clip: { html: string; text: string }, parse: (html: string) => Document): string[][] | null {
  let rows: string[][] = [];
  if (/<table/i.test(clip.html)) {
    const page = parse(clip.html);
    for (const el of page.querySelectorAll('style, script, title')) el.remove();
    const tables = page.querySelectorAll('table');
    // Text around the table would be lost.
    if (tables.length === 1 && (page.body.textContent ?? '').trim() === (tables[0].textContent ?? '').trim())
      rows = [...tables[0].querySelectorAll('tr')].map((tr) =>
        [...tr.querySelectorAll('td, th')].flatMap((cell) => {
          for (const br of cell.querySelectorAll('br')) br.replaceWith(' ');
          const text = (cell.textContent ?? '').replace(/\s+/g, ' ').trim();
          return [text, ...Array<string>(Math.min(50, Math.max(1, Number(cell.getAttribute('colspan')) || 1)) - 1).fill('')];
        }),
      );
  } else if (clip.text.includes('\t') && !/\\\\|\\begin/.test(clip.text)) {
    rows = clip.text
      .replace(/\r/g, '')
      .replace(/\n+$/, '')
      .split('\n')
      .map((l) => l.split('\t').map((c) => c.trim()));
    // Indented code has tabs too, but only at the start of its lines.
    if (rows.some((r) => r.length !== rows[0].length) || rows.every((r) => r.filter(Boolean).length < 2)) return null;
  }
  rows = rows.filter((r) => r.some(Boolean));
  const width = Math.max(0, ...rows.map((r) => r.length));
  if (rows.length < 2 || width < 2 || rows.length * width > LIMIT) return null;
  return rows.map((r) => [...r, ...Array<string>(width - r.length).fill('')]);
}

const number = /^[-+−]?[\d,.\s]*\d(?:[eE][-+]?\d+)?\s*%?$/;
/** Plain text as LaTeX. */
export function texOf(text: string): string {
  if (/^[-−]\d[\d,.]*$/.test(text)) return `$-${text.slice(1)}$`;
  return text.replace(/[\\{}$&#^_%~]/g, (c) =>
    c === '\\' ? '\\textbackslash{}' : c === '~' ? '\\textasciitilde{}' : c === '^' ? '\\textasciicircum{}' : `\\${c}`,
  );
}

/** LaTeX for these cells. `|` marks where the cursor goes. Inside a tabular, only the rows. */
export function table(rows: string[][], doc: string, inside: boolean): string {
  const lines = rows.map((r) => `${r.map(texOf).join(' & ')} \\\\`);
  if (inside) return `${lines.join('\n')}\n`;
  const nice = /\\usepackage(\[[^\]]*\])?\{[^}]*\bbooktabs\b/.test(doc);
  const rule = (name: string) => `    \\${nice ? name : 'hline'}`;
  const columns = rows[0].map((_, i) => (rows.slice(1).every((r) => !r[i] || number.test(r[i])) && rows.slice(1).some((r) => r[i]) ? 'r' : 'l')).join('');
  return [
    '\\begin{table}[htbp]',
    '  \\centering',
    '  \\caption{|}',
    '  \\label{tab:}',
    `  \\begin{tabular}{${columns}}`,
    rule('toprule'),
    `    ${lines[0]}`,
    rule('midrule'),
    ...lines.slice(1).map((l) => `    ${l}`),
    rule('bottomrule'),
    '  \\end{tabular}',
    '\\end{table}',
    '',
  ].join('\n');
}

const KINDS: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg' };

/** Where a pasted picture goes: beside the project's other pictures, under a name that is free. */
export function imagePath(files: string[], type: string): string | null {
  const ext = KINDS[type];
  if (!ext) return null;
  const others = files.filter((f) => /\.(png|jpe?g|pdf|eps)$/i.test(f)).map((f) => f.slice(0, f.lastIndexOf('/') + 1));
  const count = (d: string) => others.filter((x) => x === d).length;
  const dir = others.length ? others.reduce((a, b) => (count(b) > count(a) ? b : a)) : 'figures/';
  const taken = new Set(files.map((f) => f.replace(/\.\w+$/, '')));
  let n = 1;
  while (taken.has(`${dir}image-${n}`)) n++;
  return `${dir}image-${n}.${ext}`;
}

export const figure = (path: string) =>
  `\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{${path}}\n  \\caption{|}\n  \\label{fig:}\n\\end{figure}\n`;

interface Host {
  files: () => string[];
  upload: (path: string, file: File) => Promise<void>;
  say: (text: string) => void;
  failed: (e: unknown) => void;
}

/** Puts a block in the text on lines of its own, and the cursor where its first `|` was, or after it. */
export function place(view: EditorView, text: string, from: number, to: number, marked = true) {
  const before = view.state.doc.lineAt(from);
  const lead = view.state.sliceDoc(before.from, from).trim() ? '\n' : '';
  const at = marked ? text.indexOf('|') : -1;
  const insert = lead + (marked ? text.replace('|', '') : text);
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + (at < 0 ? insert.length : lead.length + at) },
    scrollIntoView: true,
    userEvent: 'input.paste',
  });
  view.focus();
}

export function pasteTools(host: Host): Extension {
  const given: string[] = [];
  /** Where pictures that are still on their way go, while others type around them. */
  const spots = new Set<{ pos: number }>();
  const addPicture = async (view: EditorView, file: File, pos: number) => {
    const path = imagePath([...host.files(), ...given], file.type);
    if (!path) return host.say('LaTeX takes PNG and JPEG pictures. Save this one as PNG first.');
    const spot = { pos };
    given.push(path);
    spots.add(spot);
    try {
      await host.upload(path, file);
      const at = Math.min(spot.pos, view.state.doc.length);
      place(view, figure(path), at, at);
      if (
        !/\\usepackage(\[[^\]]*\])?\{[^}]*\b(graphicx|graphics)\b|\{(beamer|revtex)/.test(view.state.doc.toString()) &&
        /\\documentclass/.test(view.state.doc.toString())
      )
        host.say(`Saved as ${path}. The document needs \\usepackage{graphicx} to show it.`);
      else host.say(`Saved as ${path}`);
    } catch (e) {
      host.failed(e);
    } finally {
      spots.delete(spot);
    }
  };
  const follow = EditorView.updateListener.of((u) => {
    if (u.docChanged) for (const s of spots) s.pos = u.changes.mapPos(s.pos, 1);
  });
  const handlers = EditorView.domEventHandlers({
    paste(event, view) {
      const data = event.clipboardData;
      if (!data || view.state.readOnly) return false;
      const { from, to } = view.state.selection.main;
      const text = data.getData('text/plain');
      const rows = rowsOf({ html: data.getData('text/html'), text }, (html) => new DOMParser().parseFromString(html, 'text/html'));
      if (rows) {
        event.preventDefault();
        const before = view.state.sliceDoc(Math.max(0, from - 20_000), from);
        const inside = before.lastIndexOf('\\begin{tabular') > before.lastIndexOf('\\end{tabular');
        place(view, table(rows, view.state.doc.toString(), inside), from, to, !inside);
        host.say(`Pasted as a table of ${rows.length} rows. Undo to get rid of it.`);
        return true;
      }
      const picture = !text && [...data.files].find((f) => f.type.startsWith('image/'));
      if (!picture) return false;
      event.preventDefault();
      void addPicture(view, picture, from);
      return true;
    },
    drop(event, view) {
      const picture = [...(event.dataTransfer?.files ?? [])].find((f) => f.type.startsWith('image/'));
      if (!picture || view.state.readOnly) return false;
      event.preventDefault();
      event.stopPropagation();
      void addPicture(view, picture, view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head);
      return true;
    },
  });
  return [follow, handlers];
}
