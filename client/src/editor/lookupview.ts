import { Facet, Prec, StateEffect, StateField, type Extension } from '@codemirror/state';
import { EditorView, hoverTooltip, keymap, showTooltip, type Tooltip } from '@codemirror/view';
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { thingAt, type Thing } from '../../../shared/names';
import { live } from '../live';
import type { WritingHost } from './host';
import { lookUp, type Found } from './lookup';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** Shows what a reference, a citation, a picture or a file is, and goes there. */

const node = (tag: string, cls: string, text = '') => {
  const n = document.createElement(tag);
  n.className = cls;
  n.textContent = text;
  return n;
};

const PICTURE = { width: 420, height: 260 };

/** The first page of a PDF, small. */
async function pdfPicture(src: string, box: HTMLElement) {
  const task = pdfjs.getDocument({ url: src });
  try {
    const page = await (await task.promise).getPage(1);
    const size = page.getViewport({ scale: 1 });
    const scale = Math.min(PICTURE.width / size.width, PICTURE.height / size.height, 3);
    const viewport = page.getViewport({ scale: scale * Math.min(2, devicePixelRatio || 1) });
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [Math.ceil(viewport.width), Math.ceil(viewport.height)];
    canvas.style.width = `${Math.round(size.width * scale)}px`;
    await page.render({ canvas, viewport }).promise;
    box.replaceChildren(canvas);
  } finally {
    void task.destroy();
  }
}

async function showPicture(url: string, file: string, box: HTMLElement) {
  const src = await live.file(url);
  try {
    if (/\.pdf$/i.test(file)) await pdfPicture(src, box);
    else if (/\.(png|jpe?g|gif|webp)$/i.test(file)) {
      const img = document.createElement('img');
      img.alt = '';
      await new Promise((ok, no) => {
        img.onload = ok;
        img.onerror = no;
        img.src = src;
      });
      box.replaceChildren(img);
    } else box.replaceChildren(node('div', 'lookup-note', 'This kind of picture has no preview here.'));
  } finally {
    if (src.startsWith('blob:')) URL.revokeObjectURL(src);
  }
}

/** A card with what was found. Pictures, formulas and file contents come in when they are ready. */
export function card(found: Found, projectId: string, macros: Record<string, string>, open: (() => void) | null): HTMLElement {
  const box = node('div', 'lookup');
  const raw = (file: string) => `/api/projects/${projectId}/raw?path=${encodeURIComponent(file)}`;
  const later = (work: (slot: HTMLElement) => Promise<void>, failed: string) => {
    const slot = node('div', 'lookup-slot');
    slot.append(node('span', 'spinner'), node('span', 'lookup-note', 'Loading'));
    box.append(slot);
    void work(slot).catch(() => slot.replaceChildren(node('div', 'lookup-note', failed)));
  };
  box.append(node('div', 'lookup-title', found.title));
  if (found.formula)
    later(async (slot) => {
      const { math } = await import('./render');
      slot.replaceChildren(math(`\\begin{aligned}${found.formula}\\end{aligned}`, true, macros));
    }, 'This formula could not be drawn.');
  if (found.picture) later((slot) => showPicture(raw(found.picture!), found.picture!, slot), 'This picture could not be shown.');
  if (found.text) {
    const text = node('div', 'lookup-text', found.text);
    box.append(text);
    if (/[\\$~]/.test(found.text)) void import('./render').then(({ rich }) => text.replaceChildren(...rich(found.text!, macros)));
  }
  if (found.lines)
    later(async (slot) => {
      const src = await live.file(raw(found.lines!));
      const res = await fetch(src);
      if (!res.ok) throw new Error();
      const text = await res.text();
      if (src.startsWith('blob:')) URL.revokeObjectURL(src);
      const lines = text.trimStart().split('\n');
      slot.replaceChildren(node('pre', 'lookup-lines', lines.slice(0, 10).join('\n') || 'This file is empty.'));
    }, 'This file could not be read.');
  if (found.note) box.append(node('div', 'lookup-note', found.note));
  if (open && found.at) {
    const b = node('button', 'link lookup-open', 'Go there');
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = open;
    box.append(b);
  }
  return box;
}

/** The same steps for a menu, about the thing at the cursor. False when there is nothing there. */
export const lookupActions = Facet.define<Record<'show' | 'go' | 'rename', (view: EditorView) => boolean>>();

const showCard = StateEffect.define<{ pos: number; make: () => HTMLElement } | null>();
const cardField = StateField.define<Tooltip | null>({
  create: () => null,
  update(tip, tr) {
    for (const e of tr.effects) if (e.is(showCard)) return e.value && { pos: e.value.pos, above: true, create: () => ({ dom: e.value!.make() }) };
    return tr.docChanged || tr.selection ? null : tip;
  },
  provide: (f) => showTooltip.from(f),
});

export function lookupTools(host: () => WritingHost, path: string, macros: (doc: string) => Record<string, string>): Extension {
  const find = (view: EditorView, thing: Thing) => lookUp(thing, view.state.doc.toString(), path, host().symbols());
  const here = (view: EditorView) => thingAt(view.state.doc.toString(), view.state.selection.main.head);
  /** The answer with names and numbers as they are now, or as they were when the server takes its time. */
  const findFresh = async (view: EditorView, thing: Thing) => {
    await Promise.race([host().fresh(), new Promise((ok) => setTimeout(ok, 500))]);
    return find(view, thing);
  };
  /** Goes to where it is, or says why that is not possible. */
  const go = (view: EditorView, thing: Thing): boolean => {
    const now = find(view, thing);
    if (now.at) host().open(now.at);
    else
      void findFresh(view, thing).then((found) => {
        if (!view.dom.isConnected) return;
        if (found.at) host().open(found.at);
        else view.dispatch({ effects: showCard.of({ pos: Math.min(thing.from, view.state.doc.length), make: () => card(found, host().projectId, {}, null) }) });
      });
    return true;
  };
  const make = (view: EditorView, found: Found) => () => {
    const dom = card(found, host().projectId, macros(view.state.doc.toString()), found.at ? () => host().open(found.at!) : null);
    // The card gets taller when its picture arrives, and may need another place then.
    new ResizeObserver(() => view.dom.isConnected && view.requestMeasure()).observe(dom);
    return dom;
  };
  const show = (view: EditorView): boolean => {
    const thing = here(view);
    if (!thing) return false;
    const { doc } = view.state;
    void findFresh(view, thing).then((found) => {
      if (!view.dom.isConnected || view.state.doc !== doc) return;
      view.dispatch({
        effects: [
          showCard.of({ pos: thing.from, make: make(view, found) }),
          EditorView.announce.of([found.title, found.text, found.note].filter(Boolean).join('. ')),
        ],
      });
    });
    return true;
  };
  const goHere = (view: EditorView) => {
    const thing = here(view);
    return !!thing && go(view, thing);
  };
  const rename = (view: EditorView) => {
    const thing = here(view);
    if (!thing || view.state.readOnly || (thing.kind !== 'label' && thing.kind !== 'cite')) return false;
    host().rename(thing);
    return true;
  };
  return [
    cardField,
    lookupActions.of({ show, go: goHere, rename }),
    hoverTooltip(
      async (view, pos) => {
        const thing = thingAt(view.state.doc.toString(), pos);
        if (!thing || thing.defines) return null;
        const { doc } = view.state;
        const found = await findFresh(view, thing);
        // The underline already says that something is missing.
        if (found.missing || view.state.doc !== doc) return null;
        return { pos: thing.start, end: thing.end, above: true, create: () => ({ dom: make(view, found)() }) };
      },
      { hideOnChange: true, hoverTime: 350 },
    ),
    Prec.high(
      keymap.of([
        { key: 'F12', preventDefault: true, run: goHere },
        { key: 'Alt-Enter', run: show },
        { key: 'F2', run: rename },
        // Alt and an arrow moves by words on a Mac.
        { key: 'Alt-ArrowLeft', mac: 'Ctrl--', run: () => host().back() },
        {
          key: 'Escape',
          run(v) {
            if (!v.state.field(cardField, false)) return false;
            v.dispatch({ effects: showCard.of(null) });
            return true;
          },
        },
      ]),
    ),
    EditorView.domEventHandlers({
      mousedown(e, view) {
        if (e.button || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return false;
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
        const thing = pos === null ? null : thingAt(view.state.doc.toString(), pos);
        if (!thing) return false;
        e.preventDefault();
        return go(view, thing);
      },
    }),
  ];
}
