import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { EditorView, ViewUpdate } from '@codemirror/view';
import { badName, thingAt, usesOf } from '../../../shared/names';
import { get, post, type Symbols } from '../api';
import { Icon, isMac, keys, Modal, Popup, Spinner, toast, toastError, type Spot } from '../components/ui';
import type { CodeEditorHandle } from './CodeEditor';
import type { WritingHost } from './host';
import { letBrowserMenu } from './contextmenu';
import { lookUp } from './lookup';
import { lookupActions } from './lookupview';
import type { Command } from './Palette';
import { place } from './paste';
import { newTable, tableAround } from './table';
import { gridHost, loadPackage, type TableTools } from './tablehost';
import type { TableGrid } from './tablegrid';
import { proseIn } from './prose/marks';
import { marksIn } from './typingchecks';

interface Page {
  projectId: string;
  file: string | null;
  isTex: boolean;
  readOnly: boolean;
  /** Edits become suggestions. */
  suggesting: boolean;
  visual: boolean;
  editor: RefObject<CodeEditorHandle | null>;
  symbols: RefObject<Symbols | null>;
  loadSymbols: () => Promise<unknown>;
  /** Does something in a file, which opens first when it has to. */
  inText: (act: (ed: CodeEditorHandle) => void, path?: string | null) => void;
  onComment: () => void;
  onShowInPdf?: () => void;
  onMarks: () => void;
  /** Missing when no model is set up. */
  onRewrite?: () => void;
}

/** How old the list of labels may be before a question about one asks for a new list. */
const FRESH = 4000;

/**
 * Everything around the text that helps with writing: tables in a window, renaming, going to a
 * definition and back, and the menu under the right mouse button.
 */
export function useWriting(page: Page) {
  const now = useRef(page);
  now.current = page;
  const trail = useRef<{ file: string; pos: number }[]>([]);
  const asked = useRef<{ at: number; answer: Promise<Symbols | null> } | null>(null);
  const listeners = useRef(new Set<(u: ViewUpdate) => void>());
  const [renaming, setRenaming] = useState<{ kind: 'label' | 'cite'; name: string; to?: string } | null>(null);
  const [table, setTable] = useState<{ view: EditorView; pos: number; fresh: boolean } | null>(null);
  const [picking, setPicking] = useState(false);
  const [menu, setMenu] = useState<{ view: EditorView; at: Spot } | null>(null);

  const host = useMemo<WritingHost>(() => {
    const view = () => now.current.editor.current?.view() ?? null;
    return {
      projectId: page.projectId,
      symbols: () => now.current.symbols.current,
      fresh() {
        const last = asked.current;
        if (last && Date.now() - last.at < FRESH) return last.answer;
        const answer = now.current.loadSymbols().then(() => now.current.symbols.current);
        asked.current = { at: Date.now(), answer };
        return answer;
      },
      open({ file, line }) {
        const v = view();
        if (v && now.current.file) trail.current = [...trail.current.slice(-49), { file: now.current.file, pos: v.state.selection.main.head }];
        now.current.inText((ed) => (line ? ed.gotoLine(line) : ed.focus()), file);
      },
      back() {
        const last = trail.current.pop();
        if (last)
          now.current.inText((ed) => {
            const at = Math.min(last.pos, ed.text().length);
            ed.selectRange(at, at);
          }, last.file);
        return !!last;
      },
      rename: ({ kind, name }, to) => (kind === 'label' || kind === 'cite') && setRenaming({ kind, name, to }),
      menu: (v, at) => setMenu({ view: v, at }),
      changed: (u) => listeners.current.forEach((fn) => fn(u)),
      marked: () => now.current.onMarks(),
    };
  }, [page.projectId]);

  const tools = useMemo<TableTools>(
    () => ({
      symbols: host.symbols,
      undo: () => now.current.editor.current?.undoManager(),
      say: (text) => toast(text),
      rename: (kind, from, to) => host.rename({ kind, name: from }, to),
    }),
    [host],
  );

  const view = () => now.current.editor.current?.view() ?? null;
  const editTable = () => {
    const v = view();
    if (!v) return;
    const t = tableAround(v.state.doc.toString(), v.state.selection.main.head);
    if (t) setTable({ view: v, pos: t.from, fresh: false });
    else toast('Put the cursor in a table first. A table with commands that change its rows can only be edited as code.');
  };
  const insertTable = (rows: number, cols: number) => {
    setPicking(false);
    const v = view();
    if (!v) return;
    const { from, to } = v.state.selection.main;
    const nice = loadPackage(v.state.doc.toString(), 'booktabs', host.symbols()?.packages) === null;
    tools.undo()?.stopCapturing();
    place(v, newTable(rows, cols, nice), from, to, false);
    tools.undo()?.stopCapturing();
    const pos = v.state.doc.toString().indexOf('\\begin{tabular}', from);
    if (!now.current.visual) return setTable({ view: v, pos, fresh: true });
    // The grid is in the text already. The dialog gives the focus back first.
    setTimeout(() => {
      const grids = [...v.contentDOM.querySelectorAll<HTMLElement>('.tg')];
      const mine = grids.find((d) => v.posAtDOM(d) <= pos && v.state.doc.lineAt(v.posAtDOM(d)).to >= pos);
      mine?.querySelector<HTMLElement>('td')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    }, 0);
  };
  const act = (what: 'show' | 'go' | 'rename') => {
    const v = view();
    v?.focus();
    if (!v?.state.facet(lookupActions)[0]?.[what](v))
      toast(
        what === 'rename' ? 'Put the cursor on a label or a citation key first.' : 'Put the cursor on a reference, a citation, a picture or a file name first.',
      );
  };

  const commands: Command[] = !page.file
    ? []
    : [
        {
          id: 'w-what',
          group: 'Commands',
          icon: 'info',
          label: 'Show what this is',
          shortcut: 'Alt+Enter',
          words: 'peek hover reference citation',
          run: () => act('show'),
        },
        {
          id: 'w-goto',
          group: 'Commands',
          icon: 'arrowRight',
          label: 'Go to the definition',
          shortcut: 'F12',
          words: 'jump label bib file',
          run: () => act('go'),
        },
        {
          id: 'w-back',
          group: 'Commands',
          icon: 'arrowLeft',
          label: 'Go back to where I was',
          shortcut: isMac ? 'Ctrl+-' : 'Alt+Left',
          run: () => host.back() || toast('There is no earlier place to go back to.'),
        },
        ...(page.readOnly
          ? []
          : [
              {
                id: 'w-rename',
                group: 'Commands',
                icon: 'edit',
                label: 'Rename a label or a citation key everywhere',
                shortcut: 'F2',
                words: 'refactor',
                run: () => act('rename'),
              },
              ...(page.isTex
                ? [
                    { id: 'w-table', group: 'Commands', icon: 'table', label: 'Edit as a table', words: 'tabular grid rows columns', run: editTable },
                    { id: 'w-new-table', group: 'Insert', icon: 'table', label: 'Table', words: 'tabular rows columns', run: () => setPicking(true) },
                  ]
                : []),
            ]),
      ];

  const dialogs = (
    <>
      {menu && <TextMenu key={`${menu.at.left}-${menu.at.top}`} {...menu} page={now} host={host} onTable={editTable} onClose={() => setMenu(null)} act={act} />}
      {renaming && <RenameDialog {...renaming} projectId={page.projectId} suggesting={page.suggesting} symbols={host} onClose={() => setRenaming(null)} />}
      {picking && <SizePicker onPick={insertTable} onClose={() => setPicking(false)} />}
      {table && <TableWindow {...table} tools={tools} listeners={listeners.current} onClose={() => setTable(null)} />}
    </>
  );
  return { host, tools, commands, dialogs, insertTable: () => setPicking(true) };
}

// ---------------------------------------------------------------- the menu in the text
function TextMenu({
  view,
  at,
  page,
  host,
  act,
  onTable,
  onClose,
}: {
  view: EditorView;
  at: Spot;
  page: RefObject<Page>;
  host: WritingHost;
  act: (what: 'show' | 'go' | 'rename') => void;
  onTable: () => void;
  onClose: () => void;
}) {
  const p = page.current;
  const doc = view.state.doc.toString();
  const { main } = view.state.selection;
  const thing = thingAt(doc, main.head);
  const found = thing && lookUp(thing, doc, p.file ?? '', host.symbols());
  const run = (work: () => void) => () => {
    onClose();
    view.focus();
    work();
  };
  // Browsers let a page cut and copy after a click, and ask the person before it may paste.
  const clip = (what: 'cut' | 'copy') =>
    run(() => document.execCommand(what) || toast(`The browser did not let this ${what}. Press ${keys(what === 'cut' ? 'Mod+X' : 'Mod+C')}.`));
  const paste = run(async () => {
    try {
      const text = await navigator.clipboard.readText();
      const data = new DataTransfer();
      data.setData('text/plain', text);
      view.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    } catch {
      toast(`The browser keeps the clipboard to itself. Press ${keys('Mod+V')} to paste.`);
    }
  });
  const item = (icon: string, label: string, work: () => void, combo?: string, off = false) => (
    <button key={label} role="menuitem" disabled={off} onClick={work}>
      <Icon name={icon} /> <span>{label}</span>
      {combo && <kbd>{keys(combo)}</kbd>}
    </button>
  );
  const edit = !p.readOnly;
  // What is wrong at the cursor. With a mouse this shows over the mark.
  const wrong = marksIn(view.state, p.file ?? '').filter((m) => m.from <= main.head && main.head <= m.to);
  const prose = proseIn(view.state, main.head, main.head);
  /** Pressed once more, the keys for this menu give the browser's own one, which knows the spelling. */
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return;
    onClose();
    letBrowserMenu();
    view.focus();
  };
  return (
    <Popup
      at={at}
      onClose={(refocus) => {
        onClose();
        if (refocus) view.focus();
      }}
    >
      <div className="text-menu" onContextMenu={(e) => e.preventDefault()} onKeyDown={onKeyDown}>
        {wrong.map((m, i) => (
          <Fragment key={i}>
            {item(
              'alert',
              m.message,
              run(() => {}),
            )}
            {edit &&
              m.fix &&
              item(
                'check',
                m.fix.label,
                run(() => m.fix!.run(view)),
              )}
          </Fragment>
        ))}
        {prose.map((m, i) => (
          <Fragment key={`p${i}`}>
            {item(
              'info',
              m.message,
              run(() => {}),
            )}
            {m.acts.map((a) =>
              item(
                a.fix ? 'check' : 'more',
                a.label,
                run(() => a.run(view)),
              ),
            )}
          </Fragment>
        ))}
        {wrong.length + prose.length > 0 && <hr />}
        {edit && item('trash', 'Cut', clip('cut'), 'Mod+X', main.empty)}
        {item('copy', 'Copy', clip('copy'), 'Mod+C', main.empty)}
        {edit && item('pin', 'Paste', paste, 'Mod+V')}
        <hr />
        {edit && item('comment', 'Comment on this', run(p.onComment), 'Mod+Shift+C', main.empty)}
        {edit && p.onRewrite && item('wand', 'Suggest a rewrite', run(p.onRewrite), undefined, main.empty)}
        {p.isTex && p.onShowInPdf && item('pdf', 'Show in the PDF', run(p.onShowInPdf))}
        {thing && (
          <>
            <hr />
            {item(
              'info',
              'Show what this is',
              run(() => act('show')),
              'Alt+Enter',
            )}
            {item(
              'arrowRight',
              'Go to the definition',
              run(() => act('go')),
              'F12',
              !found?.at || thing.defines,
            )}
            {edit &&
              (thing.kind === 'label' || thing.kind === 'cite') &&
              item(
                'edit',
                'Rename everywhere',
                run(() => act('rename')),
                'F2',
              )}
          </>
        )}
        {edit && p.isTex && tableAround(doc, main.head) && (
          <>
            <hr />
            {item('table', 'Edit as a table', run(onTable))}
          </>
        )}
        {edit && <p className="menu-title">Shift+F10 again: the browser's menu, with the spelling</p>}
      </div>
    </Popup>
  );
}

// ---------------------------------------------------------------- renaming
function RenameDialog({
  projectId,
  kind,
  name,
  to,
  suggesting,
  symbols,
  onClose,
}: {
  projectId: string;
  kind: 'label' | 'cite';
  name: string;
  to?: string;
  suggesting: boolean;
  symbols: WritingHost;
  onClose: () => void;
}) {
  const [next, setNext] = useState(to ?? name);
  const [found, setFound] = useState<{ total: number; files: number; where: string[] } | null>(null);
  const [failed, setFailed] = useState('');
  const [synced, setSynced] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const query = useMemo(() => ({ query: usesOf(kind, name), regex: true, matchCase: true }), [kind, name]);
  const what = kind === 'label' ? 'label' : 'citation key';
  useEffect(() => {
    void symbols.fresh();
    post<{ total: number; files: number; hits: { file: string }[] }>(`/api/projects/${projectId}/search`, query).then(
      (r) => setFound({ ...r, where: [...new Set(r.hits.map((h) => h.file))] }),
      (e: Error) => setFailed(e.message),
    );
    if (kind === 'cite')
      get<{ file: string; label: string }[]>(`/api/projects/${projectId}/refs`).then(
        (list) => {
          const file = symbols.symbols()?.cites.find((c) => c.key === name)?.file;
          setSynced(list.find((s) => s.file === file)?.label ?? null);
        },
        () => {},
      );
  }, [query]);

  const wanted = next.trim();
  const taken =
    wanted !== name && (kind === 'label' ? symbols.symbols()?.labels.some((l) => l.name === wanted) : symbols.symbols()?.cites.some((c) => c.key === wanted));
  const wrong = badName(wanted) ?? (taken ? `There is already a ${what} with this name.` : null);
  const places = (n: number) => `${n} ${n === 1 ? 'place' : 'places'}`;
  const rename = async () => {
    if (wrong || busy || !found?.total) return;
    if (wanted === name) return onClose();
    setBusy(true);
    try {
      const r = await post<{ replaced: number; files: number }>(`/api/projects/${projectId}/replace`, { ...query, replacement: wanted, suggest: suggesting });
      toast(suggesting ? `Suggested in ${places(r.replaced)}` : `Renamed in ${places(r.replaced)}`, 'success');
      onClose();
    } catch (e) {
      toastError(e);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Rename the ${what}`}
      onClose={onClose}
      className="confirm"
      footer={
        <>
          <button onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!found?.total || !!wrong || busy} onClick={rename}>
            {busy && <Spinner />}
            {suggesting ? 'Suggest it' : 'Rename'}
            {found?.total ? ` in ${places(found.total)}` : ''}
          </button>
        </>
      }
    >
      <label>
        New name for {name}
        <input
          autoFocus
          value={next}
          spellCheck={false}
          aria-invalid={!!wrong}
          aria-describedby="rename-says"
          onFocus={(e) => e.target.select()}
          onChange={(e) => setNext(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void rename()}
        />
      </label>
      <p id="rename-says" className="muted small" role="status">
        {failed ||
          (wrong && wanted !== name ? wrong : null) ||
          (!found
            ? 'Counting where it is used.'
            : found.total
              ? `It is in ${places(found.total)} in ${found.files === 1 ? found.where[0] : `${found.files} files: ${found.where.slice(0, 5).join(', ')}${found.files > 5 ? ' and more' : ''}`}. ${
                  suggesting ? 'Each one becomes a suggestion.' : 'A version is saved first, so you can go back.'
                }`
              : 'It was not found in the project any more.')}
      </p>
      {synced && <p className="muted small">This reference comes from {synced}. Change the key there too, or the next sync brings the old one back.</p>}
    </Modal>
  );
}

// ---------------------------------------------------------------- tables
const MOST = { rows: 8, cols: 8 };
function SizePicker({ onPick, onClose }: { onPick: (rows: number, cols: number) => void; onClose: () => void }) {
  const [size, setSize] = useState({ r: 3, c: 3 });
  const box = useRef<HTMLDivElement>(null);
  const go = (r: number, c: number) => {
    const next = { r: Math.max(1, Math.min(MOST.rows, r)), c: Math.max(1, Math.min(MOST.cols, c)) };
    setSize(next);
    box.current?.querySelector<HTMLElement>(`[data-at="${next.r}-${next.c}"]`)?.focus();
  };
  useEffect(() => go(3, 3), []);
  const says = (r: number, c: number) => `${r} ${r === 1 ? 'row' : 'rows'}, ${c} ${c === 1 ? 'column' : 'columns'}`;
  return (
    <Modal title="Insert a table" onClose={onClose} className="confirm">
      <div
        className="size-picker"
        role="grid"
        aria-label="Size of the table"
        ref={box}
        onKeyDown={(e) => {
          const by = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
          if (!by) return;
          e.preventDefault();
          go(size.r + by[0], size.c + by[1]);
        }}
      >
        {Array.from({ length: MOST.rows * MOST.cols }, (_, i) => {
          const [r, c] = [Math.floor(i / MOST.cols) + 1, (i % MOST.cols) + 1];
          return (
            <button
              key={i}
              data-at={`${r}-${c}`}
              className={r <= size.r && c <= size.c ? 'in' : ''}
              tabIndex={r === size.r && c === size.c ? 0 : -1}
              aria-label={says(r, c)}
              onMouseEnter={() => setSize({ r, c })}
              onFocus={() => setSize({ r, c })}
              onClick={() => onPick(r, c)}
            />
          );
        })}
      </div>
      <p className="size-picked" aria-hidden>
        {says(size.r, size.c)}
      </p>
      <p className="muted small">Pick a size with the mouse or the arrow keys. You can add rows and columns later.</p>
    </Modal>
  );
}

/** The table at a position as a grid in a window, for the source view. */
function TableWindow({
  view,
  pos,
  fresh,
  tools,
  listeners,
  onClose,
}: {
  view: EditorView;
  pos: number;
  /** It was made just now, so the first cell is open. */
  fresh: boolean;
  tools: TableTools;
  listeners: Set<(u: ViewUpdate) => void>;
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const grid = useRef<TableGrid | null>(null);
  const [state, setState] = useState<'loading' | 'open' | 'lost'>('loading');
  const shut = useCallback(() => {
    // A cell that is open is saved by leaving it.
    (document.activeElement as HTMLElement | null)?.blur();
    setTimeout(onClose, 0);
  }, [onClose]);
  useEffect(() => {
    let at = pos;
    let off = false;
    const text = () => {
      const src = view.state.doc.toString();
      const t = tableAround(src, at);
      return t && src.slice(t.from, t.to);
    };
    const follow = (u: ViewUpdate) => {
      if (!u.docChanged) return;
      at = u.changes.mapPos(at, 1);
      const now = text();
      if (!now || !grid.current?.update(now)) setState('lost');
    };
    listeners.add(follow);
    void import('./tablegrid').then(({ TableGrid }) => {
      const src = text();
      if (off || !box.current) return;
      if (!src) return setState('lost');
      const g = new TableGrid(
        gridHost(view, () => at, tools, { leave: () => {} }),
        src,
        { window: true },
      );
      grid.current = g;
      box.current.append(g.dom);
      setState('open');
      g.enter(0, 0, fresh);
    });
    return () => {
      off = true;
      listeners.delete(follow);
      grid.current?.destroy();
      grid.current?.dom.remove();
    };
  }, []);
  return (
    <Modal
      title="Edit as a table"
      onClose={shut}
      wide
      className="table-window"
      footer={
        <button className="primary" onClick={shut}>
          Done
        </button>
      }
    >
      {state === 'loading' && <Spinner />}
      {state === 'lost' && <p role="alert">The table changed and can no longer be read as rows and columns. Close this window and look at its code.</p>}
      <div ref={box} hidden={state !== 'open'} />
    </Modal>
  );
}
