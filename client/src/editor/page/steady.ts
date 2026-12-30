/**
 * Keeps a selection where the pointer is. Between the lines of a page there is nothing to select, and a browser that is
 * asked for the text there takes the next one in the document, which can be the rest of the page. So while someone selects,
 * an element that can't be selected covers the empty parts of the page. It stands right behind the words that the selection
 * reached last, so that everything the pointer meets there counts as the end of those words.
 */
const layers = new Map<HTMLElement, HTMLElement>();
let listening: AbortController | null = null;
let pressed = false;
let before: Range | null = null;

const rest = (layer: HTMLElement, end: HTMLElement) => {
  if (end.parentElement !== layer || layer.lastElementChild !== end) layer.append(end);
  end.removeAttribute('style');
  layer.classList.remove('selecting');
};
const restAll = () => layers.forEach((end, layer) => rest(layer, end));

/** The piece of text at one side of a selection. `start` is the side that moves when someone selects backwards. */
function pieceAt(range: Range, start: boolean): HTMLElement | null {
  let node: Node | null = start ? range.startContainer : range.endContainer;
  if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
  // Nothing of the last piece is selected yet, so the one before it is where the selection stands.
  if (!start && range.endOffset === 0)
    do {
      while (node && !node.previousSibling) node = node.parentNode;
      node = node?.previousSibling ?? null;
    } while (node && !node.childNodes.length);
  const el = node instanceof HTMLElement ? node : null;
  return el?.parentElement?.closest('.textLayer') ? el : null;
}

/** Firefox, and Chromium since version 148, stop at the element by themselves wherever it stands. */
const knows = () => !!window.CSS?.supports?.('-moz-appearance', 'none') || Number(/\bChrome\/(\d+)/.exec(navigator.userAgent)?.[1] ?? 0) >= 148;

function onSelection() {
  const s = getSelection();
  if (!s?.rangeCount || s.isCollapsed) {
    before = null;
    if (!pressed) restAll();
    return;
  }
  const range = s.getRangeAt(0);
  for (const [layer, end] of layers) {
    if (range.intersectsNode(layer)) layer.classList.add('selecting');
    else rest(layer, end);
  }
  if (knows()) return;
  // The side that didn't move is the one where it began.
  const startMoves = !!before && before.compareBoundaryPoints(Range.END_TO_END, range) === 0 && before.compareBoundaryPoints(Range.START_TO_START, range) !== 0;
  before = range.cloneRange();
  const piece = pieceAt(range, startMoves);
  const layer = piece?.closest<HTMLElement>('.textLayer');
  const end = layer && layers.get(layer);
  if (!piece || !end || piece === end || piece.contains(end)) return;
  // Between the words it has to be told how large the page is, and it must count as text there.
  end.style.userSelect = 'text';
  end.style.width = `${layer.clientWidth}px`;
  end.style.height = `${layer.clientHeight}px`;
  if (startMoves) piece.before(end);
  else piece.after(end);
}

function listen() {
  listening = new AbortController();
  const { signal } = listening;
  document.addEventListener('pointerdown', () => (pressed = true), { signal });
  const up = () => {
    pressed = false;
    restAll();
  };
  document.addEventListener('pointerup', up, { signal });
  document.addEventListener('pointercancel', up, { signal });
  window.addEventListener('blur', up, { signal });
  document.addEventListener('selectionchange', onSelection, { signal });
}

/** Watches over the text of one page. Answers with how to stop. */
export function steady(layer: HTMLElement): () => void {
  const end = document.createElement('div');
  end.className = 'endOfContent';
  layer.append(end);
  layers.set(layer, end);
  const down = () => layer.classList.add('selecting');
  layer.addEventListener('pointerdown', down);
  if (!listening) listen();
  return () => {
    layer.removeEventListener('pointerdown', down);
    layers.delete(layer);
    end.remove();
    if (layers.size) return;
    listening?.abort();
    listening = null;
  };
}
