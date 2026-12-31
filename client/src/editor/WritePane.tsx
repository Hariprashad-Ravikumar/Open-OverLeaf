import type { ReactNode, Ref } from 'react';
import type { Comment, LogEntry, ProjectInfo, Symbols, TreeEntry } from '../api';
import { Icon, keys } from '../components/ui';
import { isPaperFile, NOT_FOR_GUESTS, NOT_FOR_LINKS } from '../../../shared/paperfiles';
import type { Change } from '../../../shared/tracking';
import { CodeEditor, type CodeEditorHandle, type EditorPrefs } from './CodeEditor';
import { FormatBar } from './FormatBar';
import type { WritingHost } from './host';
import { LinkedBar, type Links } from './LinkedFiles';
import type { OutlineEntry } from './outline';
import type { NoteMargin } from './notes/margin';
import type { ProseHost } from './prose/marks';
import { FilePreview } from './shell/FilePreview';
import { SymbolPalette } from './SymbolPalette';
import { TAB_PANEL, Tabs } from './Tabs';

interface Props {
  editorRef: Ref<CodeEditorHandle>;
  /** Acts on the open editor. */
  ed: () => CodeEditorHandle | null;
  project: ProjectInfo;
  file: string | null;
  tree: TreeEntry[];
  tabs: string[];
  errors: Map<string, number>;
  onOpen: (path: string) => void;
  onCloseTab: (path: string) => void;
  onMoveTab: (from: string, to: string) => void;
  links: Links;
  /** People who only read. */
  readOnly: boolean;
  /** People who only read or suggest. */
  locked: boolean;
  tracking: boolean;
  mustSuggest: boolean;
  onTracking: (on: boolean) => void;
  visual: boolean;
  onVisual: (on: boolean) => void;
  symbolBar: boolean;
  onSymbolBar: (on: boolean) => void;
  phone: boolean;
  /** In focus there is only the text. */
  bare: boolean;
  /** Set while the page is hidden. */
  onShowPage?: () => void;
  prefs: EditorPrefs;
  symbols: () => Symbols | null;
  entries: LogEntry[];
  outline: OutlineEntry[];
  comments: Comment[];
  draft: string | null;
  notes: (margin: NoteMargin) => ReactNode;
  activeNote: string | null;
  onPickNote: (id: string | null) => void;
  noteSays: (id: string) => string | null;
  writing: WritingHost;
  prose: ProseHost | null;
  onTable: () => void;
  onReferences: () => void;
  onComment: () => void;
  onAssist?: () => void;
  onCompile: () => void;
  onChanges: (list: Change[]) => void;
  onCursor: (line: number, column: number) => void;
  onText: (text: string, initial: boolean) => void;
  onStatus: (connected: boolean) => void;
  onGone: (reason: string, offline: boolean) => void;
  onFind: () => void;
  /** The line under the text. */
  status: ReactNode;
}

export const isTexFile = (path: string | null | undefined) => !!path && /\.(tex|ltx)$/i.test(path);

/** The source, with its tabs, its bar and the line under it. */
export function WritePane(p: Props) {
  const { project, file, visual } = p;
  const entry = p.tree.find((e) => e.path === file);
  const copied = p.links.at(file);
  const tex = isTexFile(file);
  const text = !!entry?.text;
  // In the browser edition an editor is someone who came with a link.
  const shut = !!file && (project.me.guest === true || (__BROWSER_EDITION__ && project.role === 'editor')) && !isPaperFile(file);
  return (
    <section className={`pane editor-pane ${visual && tex ? 'visual' : ''}`} aria-label="Text" data-region="text">
      {p.tabs.length > 1 && !p.bare && <Tabs tabs={p.tabs} current={file} errors={p.errors} onOpen={p.onOpen} onClose={p.onCloseTab} onMove={p.onMoveTab} />}
      {entry && copied && <LinkedBar link={copied} links={p.links} readOnly={p.locked || p.project.me.guest === true} />}
      {entry && shut && (
        <div className="linked-bar" role="note">
          <Icon name="alert" size={15} />
          <span>{__BROWSER_EDITION__ ? NOT_FOR_LINKS : NOT_FOR_GUESTS}</span>
        </div>
      )}
      {text && !p.readOnly && !copied && !shut && !p.bare && (
        <FormatBar
          tex={tex}
          visual={visual}
          palette={p.symbolBar}
          phone={p.phone}
          onVisual={(on) => {
            p.onVisual(on);
            p.ed()?.focus();
          }}
          onWrap={(a, b) => p.ed()?.wrap(a, b)}
          onPalette={() => p.onSymbolBar(!p.symbolBar)}
          onReferences={p.onReferences}
          onTable={p.onTable}
          onComment={p.onComment}
          onUndo={() => p.ed()?.undo()}
          onRedo={() => p.ed()?.redo()}
        >
          <select
            className={`mode-select ${p.tracking ? 'suggesting' : ''}`}
            value={p.tracking ? 'suggest' : 'edit'}
            disabled={p.mustSuggest}
            title={
              project.role === 'reviewer'
                ? 'You can suggest changes in this project'
                : project.trackAll
                  ? 'Suggesting is on for everyone in this project'
                  : 'Edit directly, or suggest changes for others to accept'
            }
            aria-label="Editing mode"
            onChange={(e) => p.onTracking(e.target.value === 'suggest')}
          >
            <option value="edit">Editing</option>
            <option value="suggest">Suggesting</option>
          </select>
          {p.onShowPage && (
            <button className="icon-btn" onClick={p.onShowPage} title="Show the page beside the text" aria-label="Show the page">
              <Icon name="split" />
            </button>
          )}
        </FormatBar>
      )}
      <div className="editor-main" {...(p.tabs.length > 1 && !p.bare && file ? { id: TAB_PANEL, role: 'tabpanel', 'aria-label': file.split('/').pop() } : {})}>
        {file && text ? (
          <CodeEditor
            // Someone whose rights changed starts again from the server's copy.
            key={`${file} ${p.readOnly}`}
            ref={p.editorRef}
            projectId={project.id}
            path={file}
            readOnly={p.readOnly || !!copied || shut}
            user={{ id: project.me.id, name: project.me.name, color: project.me.color }}
            tracking={p.tracking}
            onChanges={p.onChanges}
            prefs={p.prefs}
            // Two lines under one word help nobody.
            spelling={p.prose && tex ? 'off' : (project.spelling ?? project.language)}
            visual={visual && tex}
            files={() => p.tree.map((e) => e.path)}
            symbols={{ get: p.symbols }}
            entries={p.entries}
            outline={p.outline}
            comments={p.comments}
            draft={p.draft}
            notes={p.notes}
            activeNote={p.activeNote}
            onPickNote={p.onPickNote}
            noteSays={p.noteSays}
            onCompile={p.onCompile}
            onComment={p.onComment}
            onAssist={p.onAssist}
            writing={p.writing}
            prose={p.prose}
            onCursor={p.onCursor}
            onText={p.onText}
            onStatus={p.onStatus}
            onGone={p.onGone}
          />
        ) : file && entry ? (
          <FilePreview projectId={project.id} path={file} />
        ) : (
          <div className="empty">
            <Icon name="file" size={34} />
            <b>No file is open</b>
            <p>Pick one from Files, or search for it.</p>
            <button onClick={p.onFind}>
              Open a file <kbd>{keys('Mod+K')}</kbd>
            </button>
          </div>
        )}
      </div>
      {p.symbolBar && text && !p.readOnly && !p.bare && <SymbolPalette onInsert={(t) => p.ed()?.insertMath(t)} onClose={() => p.onSymbolBar(false)} />}
      {file && text && !p.bare && p.status}
    </section>
  );
}
