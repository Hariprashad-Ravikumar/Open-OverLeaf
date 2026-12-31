import { INSERTS, HEADINGS } from '../FormatBar';
import type { CodeEditorHandle } from '../CodeEditor';
import { isMac } from '../../components/ui';
import { modeShortcut, type Mode } from '../modes';
import type { Command } from '../Palette';
import type { SettingsTab } from '../SettingsDialog';
import type { Panel } from './LeftColumn';

/** What the command box can do to the screen. */
export interface CommandHost {
  phone: boolean;
  dark: boolean;
  mode: Mode;
  modes: Mode[];
  hasPdf: boolean;
  /** The open file is LaTeX that this person may change. */
  writable: boolean;
  tracking: boolean;
  /** Everybody has to suggest here, or this person has to. */
  fixedTracking: boolean;
  visual: boolean;
  ai: boolean;
  pandoc: boolean;
  withNotes: boolean;
  closed: string[];
  go(m: Mode): void;
  compile(): void;
  clean(): void;
  showLog(): void;
  forward(): void;
  panel(p: Panel | null): void;
  problems(): void;
  nextProblem(by: 1 | -1): void;
  nextNote(by: 1 | -1): void;
  focus(what: 'text' | 'both' | null): void;
  /** Closes the open file. Missing while it is the only one. */
  closeFile?(): void;
  moveTab(by: 1 | -1): void;
  /** Gives the text more room beside the page, or the page. */
  widen(by: 1 | -1): void;
  toggleColumn(): void;
  togglePage(): void;
  pageHidden: boolean;
  present(): void;
  submit(part: 'check' | 'claims' | 'reply'): void;
  words(): void;
  share(): void;
  /** The desktop app, where nobody else can come in. */
  alone?: boolean;
  /** Prints the paper's PDF. */
  print(withNotes: boolean): void;
  /** For people without an account. */
  device?: () => void;
  sync(): void;
  access(): void;
  settings(tab: SettingsTab): void;
  theme(): void;
  setVisual(on: boolean): void;
  setTracking(on: boolean): void;
  symbols(): void;
  comment(): void;
  assist(): void;
  inText(act: (ed: CodeEditorHandle) => void): void;
  download(url: string): void;
  exportAs(to: string): void;
  home(): void;
  base: string;
}

/** Every action of the screen by name, with its keys. */
export function commandsFor(h: CommandHost): Command[] {
  const list: (Command | false)[] = [];
  const add = (group: string, id: string, icon: string, label: string, run: () => void, words?: string, shortcut?: string) =>
    list.push({ group, id, icon, label, run, words, shortcut });
  const c = (...a: [id: string, icon: string, label: string, run: () => void, words?: string, shortcut?: string]) => add('Commands', ...a);
  const v = (...a: [id: string, icon: string, label: string, run: () => void, words?: string, shortcut?: string]) => add('View', ...a);
  const has = (m: Mode) => h.modes.includes(m);

  c('compile', 'play', 'Compile', h.compile, 'build run pdf', 'Mod+Enter');
  c('clean', 'restore', 'Compile from scratch', h.clean, 'clear cache delete aux clean');
  c('log', 'log', 'Show the log', h.showLog, 'errors warnings problems');
  c('problems', 'alert', 'List the problems', h.problems, 'errors warnings');
  c('next-problem', 'alert', 'Go to the next problem', () => h.nextProblem(1), 'error warning', 'F8');
  c('jump', 'arrowRight', 'Show this line on the page', h.forward, 'synctex jump pdf');
  c('find', 'search', 'Search the whole project', () => h.panel('search'), 'find replace', 'Mod+Shift+F');
  c('review', 'comment', 'All notes', () => h.panel('notes'), 'track changes review suggestions comments remarks notes');
  c('next-note', 'comment', 'Go to the next note', () => h.nextNote(1), 'suggestion comment remark', 'F9');
  c('last-note', 'comment', 'Go to the note before', () => h.nextNote(-1), 'previous suggestion comment remark', 'Shift+F9');
  c('chat', 'chat', 'Show the chat', () => h.panel('chat'), 'message talk');
  c('refs', 'book', 'Search references and cite', () => h.panel('refs'), 'bibliography zotero doi arxiv');
  c('submit', 'shield', 'Check before you submit', () => h.submit('check'), 'arxiv journal package accessibility alt text');
  c('claims', 'search', 'Compare the numbers', () => h.submit('claims'), 'claims auditor results abstract conclusion table cited papers arxiv error unit');
  c('reply', 'chat', 'Reply to reviewers', () => h.submit('reply'), 'referee response letter rebuttal decision points');
  c('words', 'list', 'Count words', h.words, 'length goal limit');
  c('share', 'share', h.alone ? 'Write with co-authors' : 'Share the project', h.share, 'share invite people members together');
  c('sync', 'git', 'Git sync', h.sync, 'github gitlab codeberg forgejo push pull commit repository');
  c('clone', 'terminal', 'Work in your own tools', h.access, 'git clone folder sync token ai assistant mcp claude');
  c('zip', 'download', 'Download the source (.zip)', () => h.download(`${h.base}/download.zip`));
  if (h.hasPdf) c('pdf', 'download', 'Download the PDF', () => h.download(`${h.base}/output.pdf?download=1`));
  if (h.hasPdf && h.withNotes) c('notes-pdf', 'download', 'Download the PDF with the notes', () => h.download(`${h.base}/notes.pdf`), 'comments annotations');
  if (h.hasPdf) c('print', 'print', 'Print the paper', () => h.print(false), 'printer paper pdf');
  if (h.hasPdf && h.withNotes) c('print-notes', 'print', 'Print the paper with the notes', () => h.print(true), 'printer comments suggestions');
  if (h.device) c('device', 'user', 'Use another device as the same person', h.device, 'tablet phone laptop link qr');
  if (h.pandoc)
    for (const [to, name] of [
      ['docx', 'Word (.docx)'],
      ['md', 'Markdown (.md)'],
      ['html', 'a web page (.html)'],
    ])
      c(`as-${to}`, 'download', `Download as ${name}`, () => h.exportAs(to), 'export convert pandoc');

  if (h.mode !== 'write') v('m-write', 'edit', 'Write', () => h.go('write'), 'editor source', modeShortcut('write', isMac));
  if (h.mode !== 'read') v('m-read', 'pdf', 'Read', () => h.go('read'), 'pdf only pages', modeShortcut('read', isMac));
  if (h.mode !== 'history') v('m-history', 'history', 'Show the history', () => h.go('history'), 'versions restore diff', modeShortcut('history', isMac));
  if (h.mode !== 'submit' && has('submit')) v('m-submit', 'send', 'Submit', () => h.go('submit'), 'journal arxiv', modeShortcut('submit', isMac));
  if (h.mode === 'write' && h.closeFile) {
    v('close-file', 'close', 'Close this file', h.closeFile, 'tab');
    v('tab-left', 'arrowLeft', 'Move the tab to the left', () => h.moveTab(-1), 'order files');
    v('tab-right', 'arrowRight', 'Move the tab to the right', () => h.moveTab(1), 'order files');
  }
  if (!h.phone && h.mode === 'write' && !h.pageHidden) {
    v('wider-text', 'split', 'Wider text', () => h.widen(1), 'divider narrower page width');
    v('wider-page', 'split', 'Wider page', () => h.widen(-1), 'divider narrower text width');
  }
  if (!h.phone) {
    v('page', 'split', h.pageHidden ? 'Show the page beside the text' : 'Text only', h.togglePage, 'editor pdf split hide layout');
    v('column', 'column', 'Show or hide the contents and files', h.toggleColumn, 'outline sidebar tree', 'Ctrl+\\');
  }
  v('focus', 'fit', 'Focus on the text', () => h.focus('text'), 'distraction free zen writing', 'Mod+Shift+Enter');
  if (!h.phone) v('focus-both', 'fit', 'Focus on the text and the page', () => h.focus('both'), 'distraction free zen');
  if (h.hasPdf) v('present', 'monitor', 'Present full screen', h.present, 'slides beamer talk');
  v('theme', h.dark ? 'sun' : 'moon', h.dark ? 'Light theme' : 'Dark theme', h.theme);

  if (h.writable) {
    v('visual', 'monitor', h.visual ? 'Show the LaTeX source' : 'Show formatted text', () => h.setVisual(!h.visual), 'visual rich text');
    for (const [name, a] of HEADINGS) add('Insert', `h-${name}`, 'outline', name, () => h.inText((ed) => ed.wrap(a, '}')), 'heading');
    for (const [icon, name, a, b] of INSERTS) add('Insert', `i-${name}`, icon, name, () => h.inText((ed) => ed.wrap(a, b)));
    add('Insert', 'i-symbol', 'sigma', 'Symbol', h.symbols, 'greek math');
    c('bold', 'edit', 'Bold', () => h.inText((ed) => ed.wrap('\\textbf{', '}')), 'textbf strong', 'Mod+B');
    c('italic', 'edit', 'Italic', () => h.inText((ed) => ed.wrap('\\textit{', '}')), 'textit emphasis', 'Mod+I');
    c('undo', 'undo', 'Undo', () => h.inText((ed) => ed.undo()), undefined, 'Mod+Z');
    c('redo', 'redo', 'Redo', () => h.inText((ed) => ed.redo()), undefined, 'Mod+Shift+Z');
    c('comment', 'comment', 'Comment on the selection', h.comment, 'remark note', 'Mod+Shift+C');
    if (h.ai) c('assist', 'wand', 'Rewrite the selection', h.assist, 'writing help ai model');
    if (!h.fixedTracking)
      c('mode', 'edit', h.tracking ? 'Edit directly' : 'Suggest instead of editing', () => h.setTracking(!h.tracking), 'track changes suggesting editing mode');
  }
  const s = (...a: [id: string, icon: string, label: string, run: () => void, words?: string]) => add('Settings', ...a);
  s('settings', 'settings', 'Project settings', () => h.settings('project'), 'compiler main document xelatex lualatex');
  s('prefs', 'sliders', 'Editor settings', () => h.settings('editor'), 'font size vim theme wrap');
  s('keys', 'keyboard', 'Keyboard shortcuts', () => h.settings('keys'));
  s('home', 'arrowLeft', 'All projects', h.home);
  return (list as Command[]).filter((x) => !h.closed.includes(x.id));
}
