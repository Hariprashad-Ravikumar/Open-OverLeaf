/** Every place `needle` turns up in the text of a page, as positions in `text`. */
export function findAll(text: string, needle: string): number[] {
  const hay = text.toLowerCase();
  const n = needle.toLowerCase();
  const out: number[] = [];
  for (let i = n ? hay.indexOf(n) : -1; i >= 0; i = hay.indexOf(n, i + n.length)) out.push(i);
  return out;
}

/** The end of a line separates words, as a space does. Both the search and the marks go by this. */
export const newLine = (s: string, end: boolean) => (end && s && !/\s$/.test(s) ? `${s} ` : s);

const marksByPage = new Map<number, { ranges: Range[]; active: number }>();
export const unmark = (page: number) => void marksByPage.delete(page);
/** The words that the search stands at, when they are on this page. */
export function foundOn(page: number): Range | null {
  const m = marksByPage.get(page);
  return m?.ranges[m.active] ?? null;
}

/** Marks the matches in a page's text layer. Browsers without CSS highlights still scroll to the page. */
export function markMatches(layer: HTMLElement, page: number, needle: string, active: number): Range | null {
  if (!needle) {
    marksByPage.delete(page);
  } else {
    const nodes: { node: Text; start: number }[] = [];
    let text = '';
    const walk = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (n.nodeType !== Node.TEXT_NODE) {
        text = newLine(text, n.nodeName === 'BR');
        continue;
      }
      nodes.push({ node: n as Text, start: text.length });
      text += (n as Text).data;
    }
    const place = (pos: number, end: boolean) => {
      let i = nodes.length - 1;
      while (i > 0 && (end ? nodes[i].start >= pos : nodes[i].start > pos)) i--;
      return { node: nodes[i].node, offset: Math.min(pos - nodes[i].start, nodes[i].node.length) };
    };
    const ranges = findAll(text, needle).map((s) => {
      const a = place(s, false);
      const b = place(s + needle.length, true);
      const r = document.createRange();
      r.setStart(a.node, a.offset);
      r.setEnd(b.node, b.offset);
      return r;
    });
    marksByPage.set(page, { ranges, active });
  }
  const reg = (window.CSS as unknown as { highlights?: Map<string, unknown> } | undefined)?.highlights;
  const Highlight = (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
  if (reg && Highlight) {
    const rest: Range[] = [];
    const now: Range[] = [];
    for (const m of marksByPage.values()) m.ranges.forEach((r, i) => (i === m.active ? now : rest).push(r));
    reg.set('pdf-find', new Highlight(...rest));
    reg.set('pdf-find-now', new Highlight(...now));
  }
  return foundOn(page);
}
