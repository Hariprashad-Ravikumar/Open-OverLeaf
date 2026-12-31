import { Compartment, type Extension } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';

/**
 * The line numbers stand where the editor last measured the lines. It measures again when its frame gets another width, but
 * not when that happens right after a change to the text, nor when only the text inside the frame gets narrower or wider and
 * the file is short. The numbers then stand beside the wrong lines. A new theme always makes it measure every line, so these
 * two empty ones take turns.
 */
const [one, two] = [EditorView.theme({ '&': {} }), EditorView.theme({ '&': {} })];
const turn = new Compartment();

export function measureAgain(view: EditorView) {
  view.dispatch({ effects: turn.reconfigure(turn.get(view.state) === one ? two : one) });
}

/** How much of the lower end of a box lies behind a bar over it. */
export const behind = (box: { bottom: number }, bar: { top: number; height: number } | undefined) =>
  bar ? Math.max(0, Math.min(bar.height, box.bottom - bar.top)) : 0;

/** In a low window the bar at the bottom of a phone lies over the text. The line someone types on stays above it. */
export const clearOfBar: Extension = EditorView.scrollMargins.of((view) => ({
  bottom: behind(view.scrollDOM.getBoundingClientRect(), document.querySelector('.phone-bar')?.getBoundingClientRect()),
}));

/** Measures the lines again whenever the text gets another width. */
export const watchWidth: Extension = [
  turn.of(one),
  ViewPlugin.fromClass(
    class {
      width = 0;
      watch: ResizeObserver;
      constructor(view: EditorView) {
        this.watch = new ResizeObserver(() => {
          const width = view.contentDOM.clientWidth;
          if (width === this.width || !view.dom.isConnected) return;
          this.width = width;
          measureAgain(view);
        });
        this.watch.observe(view.contentDOM);
      }
      destroy() {
        this.watch.disconnect();
      }
    },
  ),
];
