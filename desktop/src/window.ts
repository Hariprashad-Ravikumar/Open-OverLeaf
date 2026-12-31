import { app, BrowserWindow, dialog, ipcMain, Menu, screen, session, shell, type WebContents, type WebPreferences } from 'electron';
import path from 'node:path';
import { fromPage, isOwn, PAGE } from './page.js';
import type { SettingsFile } from './settings.js';

/** What the page may do without asking. It is the app's own page, and copying, pasting and presenting are all that it wants. */
const ALLOWED = new Set(['clipboard-sanitized-write', 'clipboard-read', 'fullscreen']);

const preferences = (): WebPreferences => ({
  preload: path.join(__dirname, 'preload.cjs'),
  additionalArguments: [`--ool-version=${app.getVersion()}`, `--ool-platform=${process.platform}`],
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webviewTag: false,
  // Shows the PDF that is printed or opened in a window of its own.
  plugins: true,
  spellcheck: true,
  // It has connections that the filter in page.ts doesn't see. The app uses none.
  disableBlinkFeatures: 'SharedWorker',
});

/** Opens a link in the normal browser or the mail program. Anything else stays shut, since an address can also start a program. */
function openOutside(url: string) {
  if (!URL.canParse(url)) return;
  if (['https:', 'http:', 'mailto:'].includes(new URL(url).protocol)) void shell.openExternal(url);
}

/** Keeps every page of the app on the app's own address. `stayed` hears when somebody keeps a window open for what is not saved yet. */
export function guard(stayed: () => void) {
  const refuse = (e: Electron.Event, url: string) => {
    if (isOwn(url)) return;
    e.preventDefault();
    openOutside(url);
  };
  app.on('web-contents-created', (_e, contents) => {
    // The filter in page.ts doesn't see calls between browsers. The app has none.
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    contents.on('will-navigate', (e) => refuse(e, e.url));
    contents.on('will-redirect', (e) => refuse(e, e.url));
    // The viewer for PDFs is an extension inside the browser, and stands in a frame of its own.
    contents.on('will-frame-navigate', (e) => {
      if (
        !e.isMainFrame &&
        !isOwn(e.url) &&
        !e.url.startsWith(`blob:${PAGE}/`) &&
        !/^(about:blank$|chrome-extension:\/\/mhjfbmdgcfjbbpaeojofohoefgiehjai\/)/.test(e.url)
      )
        e.preventDefault();
    });
    contents.on('will-attach-webview', (e) => e.preventDefault());
    contents.setWindowOpenHandler(({ url }) => {
      if (isOwn(url) || url.startsWith(`blob:${PAGE}/`))
        return { action: 'allow', overrideBrowserWindowOptions: { webPreferences: preferences(), title: 'Open-OverLeaf' } };
      openOutside(url);
      return { action: 'deny' };
    });
    contents.on('context-menu', (_event, at) => contextMenu(contents, at));
    contents.on('will-prevent-unload', (e) => {
      const window = BrowserWindow.fromWebContents(contents);
      const ask = { type: 'question' as const, buttons: ['Stay', 'Leave'], defaultId: 0, cancelId: 0 };
      const words = { message: 'Leave before everything is saved?', detail: 'Something you wrote or brought in has not arrived in the project yet.' };
      const answer = window ? dialog.showMessageBoxSync(window, { ...ask, ...words }) : 1;
      // Here this means: leave all the same.
      if (answer === 1) e.preventDefault();
      else stayed();
    });
  });
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((contents, what, answer, details) => answer(ALLOWED.has(what) && isOwn(details.requestingUrl ?? contents.getURL())));
  ses.setPermissionCheckHandler((_contents, what, origin) => ALLOWED.has(what) && isOwn(origin));
  ses.setDevicePermissionHandler(() => false);
  ipcMain.handle('choose-folder', async (e) => {
    if (!fromPage(e.senderFrame)) return null;
    const window = BrowserWindow.fromWebContents(e.sender);
    const options = { properties: ['openDirectory' as const, 'createDirectory' as const], buttonLabel: 'Use this folder' };
    const r = await (window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options));
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });
}

function contextMenu(contents: WebContents, at: Electron.ContextMenuParams) {
  const items: Electron.MenuItemConstructorOptions[] = [];
  if (at.isEditable && at.misspelledWord) {
    for (const word of at.dictionarySuggestions) items.push({ label: word, click: () => contents.replaceMisspelling(word) });
    if (!at.dictionarySuggestions.length) items.push({ label: 'No suggestions', enabled: false });
    items.push({ label: 'Add to the dictionary', click: () => contents.session.addWordToSpellCheckerDictionary(at.misspelledWord) }, { type: 'separator' });
  }
  if (at.isEditable) items.push({ role: 'cut', enabled: at.editFlags.canCut });
  if (at.isEditable || at.selectionText) items.push({ role: 'copy', enabled: at.editFlags.canCopy });
  if (at.isEditable) items.push({ role: 'paste', enabled: at.editFlags.canPaste }, { role: 'selectAll' });
  if (items.length) Menu.buildFromTemplate(items).popup();
}

export function openWindow(path: string, settings: SettingsFile, show = true): BrowserWindow {
  const { bounds, maximized } = settings.now;
  // A screen that is gone would leave the window where nobody sees it.
  const seen =
    bounds &&
    screen
      .getAllDisplays()
      .some(({ workArea: a }) => bounds.x < a.x + a.width - 50 && bounds.x + bounds.width > a.x + 50 && bounds.y >= a.y - 10 && bounds.y < a.y + a.height - 50);
  const another = BrowserWindow.getAllWindows().length > 0;
  const window = new BrowserWindow({
    ...(seen && !another ? bounds : { width: bounds?.width ?? 1360, height: bounds?.height ?? 860 }),
    minWidth: 400,
    minHeight: 300,
    show: false,
    title: 'Open-OverLeaf',
    webPreferences: preferences(),
  });
  if (maximized && !another) window.maximize();
  window.once('ready-to-show', () => show && window.show());
  let timer: NodeJS.Timeout | undefined;
  const remember = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!window.isDestroyed() && !window.isMinimized() && !window.isFullScreen())
        settings.save({ bounds: window.getNormalBounds(), maximized: window.isMaximized() });
    }, 500);
  };
  for (const what of ['resize', 'move', 'maximize', 'unmaximize'] as const) window.on(what as 'resize', remember);
  window.on('close', () => clearTimeout(timer));
  void window.loadURL(PAGE + path).catch((e: Error) => console.error('[window]', e.message));
  return window;
}
