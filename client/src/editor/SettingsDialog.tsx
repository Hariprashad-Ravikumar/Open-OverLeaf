import { useState } from 'react';
import { patch, type ProjectInfo, type TreeEntry } from '../api';
import { keys, Modal, setTheme, toastError, useTheme, type Theme, isMac } from '../components/ui';
import { languageName, SPELLING } from '../../../shared/spelling';
import { AbbreviationSettings } from './AbbreviationSettings';
import type { EditorPrefs } from './CodeEditor';
import { tabKeys } from './hooks';
import { NO_PROSE } from './prose/useProse';

export type SettingsTab = 'project' | 'editor' | 'words' | 'keys';

interface Props {
  project: ProjectInfo;
  tree: TreeEntry[];
  prefs: EditorPrefs;
  setPrefs: (p: EditorPrefs) => void;
  autoCompile: boolean;
  onAutoCompile: (on: boolean) => void;
  readOnly: boolean;
  /** The desktop app, which has the writing checker in it. */
  desktop: boolean;
  start?: SettingsTab;
  onClose: () => void;
  onSaved: () => void;
}

/** What is the same for everyone stands apart from what each person sets for themselves. */
const TABS: { who: string; note: string; tabs: [SettingsTab, string][] }[] = [
  {
    who: __BROWSER_EDITION__ ? 'For one project' : 'For everyone',
    note: __BROWSER_EDITION__ ? 'These belong to this project.' : 'These are the same for everyone in the project.',
    tabs: [['project', 'This project']],
  },
  {
    who: 'Only for you',
    note: 'These are yours and stay in this browser.',
    tabs: [
      ['editor', 'Editor'],
      ['words', 'Your shortcuts'],
      ['keys', 'Keyboard'],
    ],
  },
];

const SHORTCUTS: [string, [string, string][]][] = [
  [
    'Everywhere',
    [
      ['Mod+K', 'Open a file or run a command'],
      ['Mod+Shift+F', 'Search the whole project'],
      ['Mod+Enter', 'Compile'],
      [`${isMac ? 'Ctrl' : 'Alt'}+1 to 4`, 'Write, Read, History, Submit'],
      ['Ctrl+\\', 'Show or hide the contents and files'],
      ['Mod+Shift+Enter', 'Focus on the text, Escape to leave'],
      ['F6', 'Next part of the screen'],
      ['F8', 'Next problem, with Shift the one before'],
      ['F9', 'Next note, with Shift the one before'],
    ],
  ],
  [
    'In the text',
    [
      ['Mod+B', 'Bold'],
      ['Mod+I', 'Italic'],
      ['Mod+/', 'Turn lines into LaTeX comments'],
      ['Mod+F', 'Find and replace in this file'],
      ['Mod+Shift+C', 'Comment on the selection'],
      ['Ctrl+Space', 'Complete a command'],
      ['Alt+Enter', 'Show what a reference, citation or file is'],
      ['F12', 'Go to where it is defined'],
      [isMac ? 'Ctrl+-' : 'Alt+Left', 'Go back'],
      ['F2', 'Rename a label or citation key everywhere'],
      ['Shift+F10', "Open the menu, and once more for the browser's own, which has the spelling"],
      ['Alt+Up', 'Move the line up'],
      ['Escape', 'Then Tab leaves the text'],
      [isMac ? 'Shift+Alt+M' : 'Ctrl+M', 'Let Tab leave the text for good, or go back to indenting'],
    ],
  ],
  [
    'In the open files and the file list',
    [
      ['Enter', 'Open the file the arrow keys are on'],
      ['Delete', 'Close the tab, or delete the file in the list'],
      ['F2', 'Rename a file in the list'],
    ],
  ],
  [
    'In a table',
    [
      ['Tab', 'Next cell, and a new row after the last one'],
      ['Enter', 'Finish a cell, or open it'],
      ['Escape', 'Leave a cell as it was, then leave the table'],
    ],
  ],
  [
    'On the page',
    [
      ['Double-click', 'Go to that place in the source, in Write'],
      ['Mod+F', 'Find in the PDF'],
    ],
  ],
];

export function SettingsDialog({ project, tree, prefs, setPrefs, autoCompile, onAutoCompile, readOnly, desktop, start = 'project', onClose, onSaved }: Props) {
  // A guest can change nothing about the project, and doesn't know what a compiler is.
  const groups = project.me.guest ? TABS.slice(1) : TABS;
  const [tab, setTab] = useState<SettingsTab>(project.me.guest && start === 'project' ? 'editor' : start);
  const [, , theme] = useTheme();
  const prose = prefs.prose ?? NO_PROSE;
  const texFiles = tree.filter((e) => e.type === 'file' && /\.(tex|ltx)$/i.test(e.path)).map((e) => e.path);
  const save = async (body: Record<string, unknown>) => {
    try {
      await patch(`/api/projects/${project.id}`, body);
      onSaved();
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <Modal title="Settings" onClose={onClose} wide className="settings">
      <div className="settings-tabs" role="tablist" aria-orientation="vertical" aria-label="Settings" onKeyDown={tabKeys}>
        {groups.map((g) => (
          <div key={g.who} role="presentation">
            <span className="settings-who">{g.who}</span>
            {g.tabs.map(([id, label]) => (
              <button
                key={id}
                role="tab"
                id={`settings-${id}`}
                autoFocus={start === id}
                aria-selected={tab === id}
                aria-controls="settings-body"
                tabIndex={tab === id ? 0 : -1}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
          </div>
        ))}
      </div>
      <div className="settings-body" role="tabpanel" id="settings-body" aria-labelledby={`settings-${tab}`}>
        {(tab === 'project' || tab === 'editor') && (
          <p className="muted">
            {TABS.find((g) => g.tabs.some(([id]) => id === tab))!.note}
            {tab === 'project' && readOnly && ' Someone who can edit the project can change them.'}
          </p>
        )}
        {tab === 'project' && (
          <>
            <Setting label="Main document" note="The file that TeX starts from.">
              <select value={project.mainFile} disabled={readOnly} onChange={(e) => save({ mainFile: e.target.value })} aria-label="Main document">
                {!texFiles.includes(project.mainFile) && <option value={project.mainFile}>{project.mainFile} (missing)</option>}
                {texFiles.map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </select>
            </Setting>
            <Setting label="Spelling" note="Your browser checks the words. It needs a dictionary for the language, which you add in its own settings.">
              <select
                value={project.spelling ?? ''}
                disabled={readOnly}
                onChange={(e) => save({ spelling: e.target.value || null })}
                aria-label="Language of the spelling check"
              >
                <option value="">{project.language ? `Document\'s: ${languageName(project.language)}` : "Browser\'s language"}</option>
                <option value="off">Off</option>
                {SPELLING.map(([code, name]) => (
                  <option key={code} value={code}>
                    {name}
                  </option>
                ))}
              </select>
            </Setting>
            <Setting
              label="Compiler"
              note={
                __BROWSER_EDITION__ ? 'XeLaTeX and LuaLaTeX need an Open-OverLeaf server.' : 'BibTeX and Biber run on their own when the document needs them.'
              }
            >
              <select value={project.compiler} disabled={readOnly} onChange={(e) => save({ compiler: e.target.value })} aria-label="Compiler">
                <option value="pdflatex">pdfLaTeX</option>
                <option value="xelatex" disabled={__BROWSER_EDITION__}>
                  XeLaTeX
                </option>
                <option value="lualatex" disabled={__BROWSER_EDITION__}>
                  LuaLaTeX
                </option>
              </select>
            </Setting>
            <Setting label="Suggesting for everyone" note="Every edit becomes a suggestion that an editor accepts or rejects.">
              <Switch on={project.trackAll} disabled={readOnly} label="Suggesting for everyone" onChange={(on) => save({ trackAll: on })} />
            </Setting>
          </>
        )}
        {tab === 'editor' && (
          <>
            <h3>Look</h3>
            <Setting label="Theme">
              <div className="seg small" role="group" aria-label="Theme">
                {(
                  [
                    ['light', 'Light'],
                    ['dark', 'Dark'],
                    ['system', 'Same as system'],
                  ] as [Theme, string][]
                ).map(([id, label]) => (
                  <button key={id} className={theme === id ? 'active' : ''} aria-pressed={theme === id} onClick={() => setTheme(id)}>
                    {label}
                  </button>
                ))}
              </div>
            </Setting>
            <Setting label="Text size">
              <select value={prefs.fontSize} onChange={(e) => setPrefs({ ...prefs, fontSize: Number(e.target.value) })} aria-label="Text size">
                {[12, 13, 14, 15, 16, 18, 20].map((n) => (
                  <option key={n} value={n}>
                    {n} px
                  </option>
                ))}
              </select>
            </Setting>
            <Setting label="Wrap long lines">
              <Switch on={prefs.wrap} label="Wrap long lines" onChange={(wrap) => setPrefs({ ...prefs, wrap })} />
            </Setting>
            <h3>While you write</h3>
            <Setting label="Compile as I type">
              <Switch on={autoCompile} label="Compile as I type" onChange={onAutoCompile} />
            </Setting>
            <Setting label="Show the formula I am writing">
              <Switch on={prefs.formulas !== false} label="Show the formula I am writing" onChange={(formulas) => setPrefs({ ...prefs, formulas })} />
            </Setting>
            <Setting
              label="Point out mistakes while I write"
              note="Braces and environments that are not closed, and labels and references that don't exist. A line with % no-check switches it off for one file."
            >
              <Switch on={prefs.check !== false} label="Point out mistakes while I write" onChange={(check) => setPrefs({ ...prefs, check })} />
            </Setting>
            <Setting
              label="Check grammar and style"
              note={`For papers in English. The checker reads your text ${desktop ? 'on this computer and sends it nowhere.' : 'in this browser and sends it nowhere. It downloads once, about 8 MB.'}`}
            >
              <Switch on={prose.on} label="Check grammar and style" onChange={(on) => setPrefs({ ...prefs, prose: { ...prose, on } })} />
            </Setting>
            {prose.on && (
              <>
                <Setting label="Point out long sentences" note="Of more than 45 words.">
                  <Switch on={prose.long !== false} label="Point out long sentences" onChange={(long) => setPrefs({ ...prefs, prose: { ...prose, long } })} />
                </Setting>
                <Setting label="Point out the passive voice" note="Many papers use it on purpose.">
                  <Switch
                    on={!!prose.passive}
                    label="Point out the passive voice"
                    onChange={(passive) => setPrefs({ ...prefs, prose: { ...prose, passive } })}
                  />
                </Setting>
              </>
            )}
            <Setting label="Say the notes I come to" note="For screen readers: a comment is read out once when the cursor enters its words.">
              <Switch on={prefs.sayNotes !== false} label="Say the notes I come to" onChange={(sayNotes) => setPrefs({ ...prefs, sayNotes })} />
            </Setting>
            <Setting label="Vim keys">
              <Switch on={prefs.vim} label="Vim keys" onChange={(vim) => setPrefs({ ...prefs, vim })} />
            </Setting>
          </>
        )}
        {tab === 'words' && <AbbreviationSettings list={prefs.abbreviations ?? []} onChange={(abbreviations) => setPrefs({ ...prefs, abbreviations })} />}
        {tab === 'keys' &&
          SHORTCUTS.map(([group, list]) => (
            <section key={group} className="shortcuts">
              <h3>{group}</h3>
              {list.map(([combo, what]) => (
                <div key={combo} className="shortcut">
                  <span>{what}</span>
                  <kbd>{keys(combo)}</kbd>
                </div>
              ))}
            </section>
          ))}
      </div>
    </Modal>
  );
}

function Setting({ label, note, children }: { label: string; note?: string; children: React.ReactNode }) {
  return (
    <div className="setting">
      <div>
        <div className="setting-label">{label}</div>
        {note && <div className="muted small">{note}</div>}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  );
}

export function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button className={`switch ${on ? 'on' : ''}`} role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}>
      <span />
    </button>
  );
}
