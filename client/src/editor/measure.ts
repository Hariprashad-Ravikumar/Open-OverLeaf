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
