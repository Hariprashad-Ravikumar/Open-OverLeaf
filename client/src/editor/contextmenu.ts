import { EditorSelection, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import type { WritingHost } from './host';

let browsersTurn = 0;
/** The next menu in the text is the browser's own. The event for it comes right after the key. */
export const letBrowserMenu = () => void (browsersTurn = Date.now() + 1000);

/** Opens our own menu for the right mouse button, the menu key and Shift+F10. Shift and the right button give the browser's. */
export function textMenu(host: () => WritingHost): Extension {
  const atCursor = (view: EditorView): boolean => {
    const { head } = view.state.selection.main;
    const at = view.coordsAtPos(head) ?? view.dom.getBoundingClientRect();
    host().menu(view, { left: at.left, right: at.left, top: at.top, bottom: at.bottom });
    return true;
  };
  return [
    keymap.of([
      { key: 'Shift-F10', run: atCursor, preventDefault: true },
      { key: 'ContextMenu', run: atCursor, preventDefault: true },
    ]),
    EditorView.domEventHandlers({
      contextmenu(e, view) {
        // On a touch screen a long press selects text, and the system's own menu goes with that.
        if ((e.shiftKey && e.button === 2) || (e as PointerEvent).pointerType === 'touch') return false;
        if (Date.now() < browsersTurn) {
          browsersTurn = 0;
          return false;
        }
        e.preventDefault();
        // The menu key sends this event too on some systems, without a place.
        if (e.button !== 2) return atCursor(view);
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
        const { main } = view.state.selection;
        if (pos !== null && (pos < main.from || pos > main.to)) view.dispatch({ selection: EditorSelection.cursor(pos), userEvent: 'select.pointer' });
        host().menu(view, { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY });
        return true;
      },
    }),
  ];
}
