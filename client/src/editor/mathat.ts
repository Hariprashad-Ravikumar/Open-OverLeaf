const ENV = /\\(begin|end)\{((?:equation|align|gather|multline|alignat|flalign|eqnarray|displaymath|math)\*?)\}/g;
/** A formula longer than this is not looked at while someone types. */
const FAR = 6000;

/** The formula that a position is in, ready to be drawn, or null when it is in text. */
export function mathAt(doc: string, pos: number): { from: number; to: number; tex: string; display: boolean } | null {
  const base = Math.max(0, pos - FAR);
  // Same length as the text, with comments and escaped characters blanked, so that positions still fit.
  const src = doc.slice(base, pos + FAR).replace(/\\[$%\\]|(?<!\\)%.*/g, (m) => (m === '\\\\' ? m : ' '.repeat(m.length)));
  const at = pos - base;
  const found = (from: number, to: number, a: number, b: number, display: boolean) => {
    const tex = doc
      .slice(base + a, base + b)
      .replace(/(?<!\\)%.*/g, '')
      .replace(/\\(label|tag|nonumber|notag)\b(\{[^}]*\})?/g, '')
      .trim();
    return tex ? { from: base + from, to: base + to, tex, display } : null;
  };

  let open: { name: string; from: number; after: number } | null = null;
  for (const m of src.matchAll(ENV)) {
    if (m[1] === 'begin') {
      if (m.index >= at) break;
      open = { name: m[2], from: m.index, after: m.index + m[0].length };
    } else if (open?.name === m[2]) {
      const to = m.index + m[0].length;
      if (at > open.from && at < to) {
        // KaTeX draws an equation better without its environment, and the others only with it.
        const bare = /^(equation|displaymath|math|multline)/.test(m[2]);
        return bare ? found(open.from, to, open.after, m.index, true) : found(open.from, to, open.from, to, true);
      }
      open = null;
    }
  }

  // Dollars and brackets don't cross an empty line.
  const start = Math.max(0, src.slice(0, at).search(/\n[ \t]*\n(?![^]*\n[ \t]*\n)[^]*$/));
  const stop = /\n[ \t]*\n/.exec(src.slice(at));
  const end = stop ? at + stop.index : src.length;
  const token = /\$\$|\$|\\\(|\\\)|\\\[|\\\]/g;
  token.lastIndex = start;
  let begun: { what: string; at: number } | null = null;
  for (let m = token.exec(src); m && m.index < end; m = token.exec(src)) {
    const what = m[0];
    if (!begun) {
      if (what === '\\)' || what === '\\]') continue;
      if (m.index >= at) return null;
      begun = { what, at: m.index };
    } else if (what === ({ $: '$', $$: '$$', '\\(': '\\)', '\\[': '\\]' } as Record<string, string>)[begun.what]) {
      const to = m.index + what.length;
      if (at > begun.at && at < to) return found(begun.at, to, begun.at + begun.what.length, m.index, begun.what === '$$' || begun.what === '\\[');
      begun = null;
    }
  }
  return null;
}

/** Whether the text up to the cursor leaves a formula open. */
export function inMath(before: string): boolean {
  const text = before.slice(before.search(/\n\s*\n[^]*$/) + 1).replace(/\\[\\$%]/g, '');
  const env = /\\begin\{(equation|align|gather|multline|eqnarray|displaymath|math)\*?\}(?![^]*\\end\{\1)/.test(before);
  const last = Math.max(text.lastIndexOf('\\('), text.lastIndexOf('\\['));
  const open = last >= 0 && last > Math.max(text.lastIndexOf('\\)'), text.lastIndexOf('\\]'));
  return env || open || (text.match(/\$/g) ?? []).length % 2 === 1;
}
