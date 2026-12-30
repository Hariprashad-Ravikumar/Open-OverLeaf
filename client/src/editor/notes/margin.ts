import { StateEffect, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';

/** The words a note is about. The editor moves it along with every change to the text. */
export interface Anchor {
  id: string;
  kind: 'comment' | 'suggestion' | 'draft';
  from: number;
  to: number;
}

/** Replaces the anchors of the kinds it names. */
export const setAnchors = StateEffect.define<{ kinds: Anchor['kind'][]; list: Anchor[] }>();
export const setActive = StateEffect.define<string | null>();

interface Noted {
  /** In the order of the text. */
  anchors: Anchor[];
  active: string | null;
  marks: DecorationSet;
}

const mark = (cls: string) => Decoration.mark({ class: cls });
const COMMENT = mark('cm-comment-mark');
const COMMENT_NOW = mark('cm-comment-mark now');
const CHANGE_NOW = mark('cm-change-now');

function marksOf(anchors: Anchor[], active: string | null): DecorationSet {
  const ranges = anchors.flatMap((a) => {
    const now = a.id === active || a.kind === 'draft';
    if (a.to <= a.from || (a.kind === 'suggestion' && !now)) return [];
    return (a.kind === 'suggestion' ? CHANGE_NOW : now ? COMMENT_NOW : COMMENT).range(a.from, a.to);
  });
  return Decoration.set(ranges, true);
}

export const noteField = StateField.define<Noted>({
  create: () => ({ anchors: [], active: null, marks: Decoration.none }),
  update(was, tr) {
    let { anchors, active } = was;
    if (tr.docChanged)
      anchors = anchors.map((a) => {
        const from = tr.changes.mapPos(a.from, a.to > a.from ? 1 : -1);
        return { ...a, from, to: Math.max(from, tr.changes.mapPos(a.to, -1)) };
      });
    for (const e of tr.effects) {
      if (e.is(setActive)) active = e.value;
      if (!e.is(setAnchors)) continue;
      const { kinds, list } = e.value;
      const size = tr.newDoc.length;
      const fresh = list.map((a) => ({ ...a, from: Math.min(a.from, size), to: Math.min(a.to, size) }));
      anchors = [...anchors.filter((a) => !kinds.includes(a.kind)), ...fresh].sort((a, b) => a.from - b.from || a.to - b.to);
    }
    return anchors === was.anchors && active === was.active ? was : { anchors, active, marks: marksOf(anchors, active) };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.marks),
});

/** The smallest note whose words hold a place in the text. */
export function noteAt(anchors: Anchor[], pos: number): string | null {
  const here = anchors.filter((a) => a.kind !== 'draft' && a.from <= pos && pos <= a.to);
  return here.sort((a, b) => a.to - a.from - (b.to - b.from))[0]?.id ?? null;
}

export interface MarginState {
  /** Whole notes beside the text, small marks when the text needs the room, or nothing when there is no note. */
  layout: 'none' | 'marks' | 'wide';
  width: number;
  /** Where the words of each note stand, from the top of the text, in its order. */
  wants: { id: string; want: number }[];
}

/** The text keeps this many letters to a line before notes get room beside it. */
export const KEEP = 60;
const WIDE = [160, 300] as const;
const MARKS = 30;

export function marginLayout(room: number): Pick<MarginState, 'layout' | 'width'> {
  return room >= WIDE[0] ? { layout: 'wide', width: Math.min(Math.floor(room), WIDE[1]) } : { layout: 'marks', width: MARKS };
}

/** The column for notes. It scrolls with the text without being part of it, and React draws the notes in it. */
export class NoteMargin {
  readonly dom = document.createElement('aside');
  state: MarginState = { layout: 'none', width: 0, wants: [] };
  private watchers = new Set<() => void>();

  constructor(readonly view: EditorView) {
    this.dom.className = 'cm-notes';
    this.dom.dataset.region = 'notes';
    this.dom.setAttribute('aria-label', 'Notes');
    this.dom.hidden = true;
    view.scrollDOM.append(this.dom);
  }

  readonly watch = (fn: () => void) => {
    this.watchers.add(fn);
    return () => void this.watchers.delete(fn);
  };

  measure() {
    this.view.requestMeasure({ key: this, read: (view) => this.read(view), write: (next) => this.set(next) });
  }

  private read(view: EditorView): MarginState {
    const { anchors } = view.state.field(noteField);
    if (!anchors.length) return { layout: 'none', width: 0, wants: [] };
    const box = view.scrollDOM.getBoundingClientRect();
    const gutters = view.scrollDOM.querySelector<HTMLElement>('.cm-gutters')?.offsetWidth ?? 0;
    const inner = view.scrollDOM.clientWidth;
    // The visual editor has room around the text.
    const css = getComputedStyle(view.contentDOM);
    const pad = (parseFloat(css.paddingLeft) || 0) + (parseFloat(css.paddingRight) || 0);
    // Nothing has a width before the first layout.
    const room = inner ? inner - gutters - pad - KEEP * view.defaultCharacterWidth - 16 : WIDE[1];
    const zero = box.top - view.scrollDOM.scrollTop;
    const wants = anchors.map(({ id, from }) => {
      const seen = from >= view.viewport.from && from <= view.viewport.to ? view.coordsAtPos(from, 1) : null;
      const top = seen ? seen.top : view.documentTop + view.lineBlockAt(from).top;
      return { id, want: Math.max(0, Math.round(top - zero)) };
    });
    return { ...marginLayout(room), wants };
  }

  private set(next: MarginState) {
    const was = this.state;
    const same =
      was.layout === next.layout &&
      was.width === next.width &&
      was.wants.length === next.wants.length &&
      was.wants.every((w, i) => w.id === next.wants[i].id && w.want === next.wants[i].want);
    if (same) return;
    this.state = next;
    this.dom.hidden = next.layout === 'none';
    this.dom.className = `cm-notes ${next.layout}`;
    this.dom.style.width = `${next.width}px`;
    this.watchers.forEach((fn) => fn());
  }
}

interface Options {
  onReady: (m: NoteMargin | null) => void;
  /** Someone put the cursor into the words of a note, or out of them. */
  onPick: (id: string | null) => void;
  /** What a screen reader says when the cursor comes into the words of a note. Null for nothing. */
  says: (id: string) => string | null;
}

export function noteMargin({ onReady, onPick, says }: Options): Extension {
  return [
    noteField,
    ViewPlugin.fromClass(
      class {
        margin: NoteMargin;
        /** The note that the cursor is in, which is said once. */
        inside: string | null = null;
        constructor(view: EditorView) {
          this.margin = new NoteMargin(view);
          onReady(this.margin);
        }
        update(u: ViewUpdate) {
          if (u.docChanged || u.geometryChanged || u.viewportChanged || u.startState.field(noteField) !== u.state.field(noteField)) this.margin.measure();
          const { main } = u.state.selection;
          if (!u.selectionSet) return;
          const at = noteAt(u.state.field(noteField).anchors, main.head);
          if (main.empty && u.transactions.some((t) => t.isUserEvent('select.pointer'))) onPick(at);
          else if (at && at !== this.inside && u.transactions.some((t) => t.isUserEvent('select'))) {
            const text = says(at);
            if (text) queueMicrotask(() => u.view.dispatch({ effects: EditorView.announce.of(text) }));
          }
          this.inside = at;
        }
        destroy() {
          onReady(null);
          this.margin.dom.remove();
        }
      },
    ),
  ];
}
