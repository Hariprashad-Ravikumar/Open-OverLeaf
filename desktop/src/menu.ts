import { app, BrowserWindow, Menu, session, shell, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { PROJECT } from './news.js';

interface Does {
  newWindow: () => void;
  openZip: () => void;
  dataDir: () => string;
  log: () => string;
  licences: string;
  lookNow: () => void;
  looks: () => boolean;
  setLooks: (on: boolean) => void;
}

const mac = process.platform === 'darwin';

/** The text editor of the page keeps its own list of steps and listens for the keys. Other fields have the browser's. */
function step(contents: WebContents | undefined, what: 'undo' | 'redo') {
  if (!contents) return;
  const press = {
    key: what === 'redo' ? 'Z' : 'z',
    code: 'KeyZ',
    keyCode: 90,
    [mac ? 'metaKey' : 'ctrlKey']: true,
    shiftKey: what === 'redo',
    bubbles: true,
    cancelable: true,
  };
  const script = `(() => {
    const at = document.activeElement;
    return !!at && !at.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify(press)}));
  })()`;
  void contents.executeJavaScript(script, true).then((done) => done || contents[what]());
}

export function setMenu(does: Does) {
  const on = (run: (contents: WebContents | undefined) => void) => () => run(BrowserWindow.getFocusedWindow()?.webContents);
  const looks: MenuItemConstructorOptions = { label: 'Look Once a Day', type: 'checkbox', checked: does.looks(), click: (item) => does.setLooks(item.checked) };
  const ses = session.defaultSession;
  const spelling = (): MenuItemConstructorOptions[] => {
    const names = new Intl.DisplayNames([app.getLocale() || 'en'], { type: 'language' });
    const chosen = ses.getSpellCheckerLanguages();
    return ses.availableSpellCheckerLanguages
      .map((code) => ({ code, label: names.of(code) ?? code }))
      .sort((a, b) => a.label.localeCompare(b.label))
      .map(({ code, label }) => ({
        label,
        type: 'checkbox',
        checked: chosen.includes(code),
        click: (item) =>
          ses.setSpellCheckerLanguages(item.checked ? [...ses.getSpellCheckerLanguages(), code] : ses.getSpellCheckerLanguages().filter((c) => c !== code)),
      }));
  };
  const template: MenuItemConstructorOptions[] = [
    ...(mac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          } satisfies MenuItemConstructorOptions,
        ]
      : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Window', accelerator: 'CmdOrCtrl+Shift+N', click: does.newWindow },
        { label: 'Open a .zip…', accelerator: 'CmdOrCtrl+O', click: does.openZip },
        { type: 'separator' },
        { label: 'Open the Data Folder', click: () => void shell.openPath(does.dataDir()) },
        { type: 'separator' },
        mac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', registerAccelerator: mac, click: on((c) => step(c, 'undo')) },
        { label: 'Redo', accelerator: 'CmdOrCtrl+Shift+Z', registerAccelerator: mac, click: on((c) => step(c, 'redo')) },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        // A Mac finds out the language by itself.
        ...(mac ? [] : [{ type: 'separator' } as const, { label: 'Spelling', submenu: spelling() }]),
      ],
    },
    {
      label: 'View',
      submenu: [
        // For a link that led to a page of its own, such as an error. The editor has the usual keys for this.
        { label: 'Back', click: on((c) => c?.navigationHistory.goBack()) },
        { role: 'reload' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    ...(mac ? [{ role: 'windowMenu' } satisfies MenuItemConstructorOptions] : []),
    {
      role: 'help',
      label: 'Help',
      submenu: [
        { label: 'How to Use Open-OverLeaf', click: () => void shell.openExternal(`${PROJECT}#readme`) },
        { label: 'Report a Problem', click: () => void shell.openExternal(`${PROJECT}/issues/new/choose`) },
        { label: 'Show the Log', click: () => shell.showItemInFolder(does.log()) },
        { label: 'Licences', click: () => void shell.openPath(does.licences) },
        { type: 'separator' },
        { label: `Version ${app.getVersion()}`, enabled: false },
        { label: 'Look for a New Version…', click: does.lookNow },
        looks,
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
