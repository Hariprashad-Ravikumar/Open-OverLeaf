import { app, BrowserWindow, dialog, powerMonitor, shell } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { json } from 'node:stream/consumers';
import { serverEnv } from './env.js';
import { Keeper } from './keeper.js';
import { ask } from './line.js';
import { setMenu } from './menu.js';
import { look, lookDaily, PROJECT } from './news.js';
import { nameScheme, PAGE, servePage } from './page.js';
import { SettingsFile } from './settings.js';
import { smoke } from './smoke.js';
import { guard, openWindow } from './window.js';

const testing = process.argv.find((a) => a.startsWith('--smoke='))?.slice(8);
app.setName('Open-OverLeaf');
nameScheme();
// A test works in folders of its own and never sees what somebody has.
if (testing) app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'open-overleaf-smoke-')));
app.setAppLogsPath(path.join(app.getPath('userData'), 'logs'));

/** What comes along beside the app's own code. While it is being worked on, both are in the folder `build`. */
const resources = app.isPackaged ? process.resourcesPath : __dirname;
const settings = new SettingsFile(path.join(app.getPath('userData'), 'settings.json'));
const ownData = path.join(app.getPath('userData'), 'data');
const dataDir = () => settings.now.dataDir ?? ownData;

let env: Record<string, string> = {};
let crashes: number[] = [];
/** Zips that somebody opened with the app before it was ready. */
let zips: string[] = [];
let ready = false;
let quitting = false;
/** The smoke test lets the server stay away for a while. */
let away: Promise<void> | null = null;

const keeper = new Keeper(path.join(resources, 'server', 'dist', 'server', 'app.js'), () => quitting || void seeTo(crashed));

const front = () => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
/** A message on the window when there is one. Answers which button was pressed. */
async function say(options: Electron.MessageBoxOptions): Promise<number> {
  const window = front();
  return (await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options))).response;
}

async function startServer() {
  await keeper.start(dataDir(), settings.now.port ?? 0, env);
  settings.save({ port: keeper.port });
}

/** Starts the server, and asks what to do for as long as it doesn't start. False when somebody gave up. */
async function startOrAsk(): Promise<boolean> {
  for (;;) {
    try {
      await startServer();
      return true;
    } catch (e) {
      if (testing) throw e;
      const answer = await say({
        type: 'error',
        message: 'Open-OverLeaf could not open your projects.',
        detail: `${(e as Error).message}\n\nThe log says more: ${keeper.log}`,
        buttons: ['Try Again', 'Show the Log', 'Quit'],
        defaultId: 0,
        cancelId: 2,
      });
      if (answer === 1) shell.showItemInFolder(keeper.log);
      if (answer === 2) return false;
    }
  }
}

/** Whether somebody is being asked about the server, or it is starting. */
let seeing = false;
async function seeTo(start: () => Promise<boolean>) {
  seeing = true;
  const on = await start().finally(() => (seeing = false));
  if (!on) app.quit();
}

/** The server ended by itself. What the windows ask in the meantime waits for the next one, so they go on where they were. */
async function crashed(): Promise<boolean> {
  crashes = [...crashes.filter((at) => at > Date.now() - 60_000), Date.now()];
  if (!testing) {
    const again = crashes.length > 1;
    const answer = await say({
      type: 'error',
      message: again ? 'The part that keeps your projects stopped again.' : 'The part of Open-OverLeaf that keeps your projects has stopped.',
      detail: again
        ? `What went wrong is in the log: ${keeper.log}\n\nPlease report it with the last lines of the log. Read them first, since the names of your files can be in there.`
        : 'Your files are safe. What you typed in the last seconds stays in the window and is saved when it runs again.',
      buttons: again ? ['Start It Again', 'Show the Log', 'Quit'] : ['Start It Again', 'Quit'],
      defaultId: 0,
      cancelId: again ? 2 : 1,
    });
    if (again && answer === 1) shell.showItemInFolder(keeper.log);
    else if (answer !== 0) return false;
  }
  await away;
  return startOrAsk();
}

/** Projects from the npm package or from an earlier server on this computer. They are used where they are, or left alone. */
async function chooseData() {
  if (settings.now.dataDir || fs.existsSync(ownData) || testing) return;
  const other = path.join(os.homedir(), '.open-overleaf');
  if (!fs.existsSync(path.join(other, 'ool.db'))) return;
  const answer = await say({
    type: 'question',
    message: 'This computer already has projects from Open-OverLeaf.',
    detail: `They are in ${other}. The app can work with them where they are. If you started Open-OverLeaf in a terminal, close it there first.`,
    buttons: ['Use These Projects', 'Start with an Empty Folder'],
    defaultId: 0,
    cancelId: 1,
  });
  settings.save({ dataDir: answer === 0 ? other : ownData });
}

const isZip = (file: string) => /\.zip$/i.test(file) && !file.startsWith('--');

/** Makes a project of a zip and shows it. */
export async function bringZip(file: string): Promise<string | null> {
  try {
    const name = path.basename(file).replace(/\.zip$/i, '');
    const { size } = await fs.promises.stat(file);
    await keeper.whenUp();
    const r = await ask(keeper, {
      method: 'POST',
      path: `/api/projects/import-zip?name=${encodeURIComponent(name)}`,
      headers: { 'x-open-overleaf': '1', 'content-type': 'application/zip', 'content-length': String(size) },
      body: fs.createReadStream(file),
    });
    const { id, error } = (await json(r)) as { id?: string; error?: string };
    if (r.statusCode !== 200 || !id) throw new Error(error ?? `The server answered with ${r.statusCode}.`);
    const window = front();
    if (window) {
      if (window.isMinimized()) window.restore();
      window.focus();
      void window.loadURL(`${PAGE}/project/${id}`);
    } else openWindow(`/project/${id}`, settings);
    return id;
  } catch (e) {
    if (!testing) void say({ type: 'error', message: `${path.basename(file)} could not be opened.`, detail: (e as Error).message });
    return null;
  }
}

async function openZips(files: string[]) {
  if (!ready) return void zips.push(...files);
  for (const file of files) await bringZip(file);
}

async function lookNow() {
  try {
    const found = await look(settings);
    keeper.knowNewer(settings.now.lookForNew === false ? null : found);
    if (!found) return void (await say({ type: 'info', message: 'This is the newest version.', detail: `Open-OverLeaf ${app.getVersion()}` }));
    const answer = await say({
      type: 'info',
      message: `Open-OverLeaf ${found} is out.`,
      detail: `This is ${app.getVersion()}. Download the new one and install it over this one. Your projects stay where they are.`,
      buttons: ['Open the Download Page', 'Later'],
      defaultId: 0,
      cancelId: 1,
    });
    if (answer === 0) void shell.openExternal(`${PROJECT}/releases/latest`);
  } catch (e) {
    void say({ type: 'warning', message: 'Could not find out whether there is a newer version.', detail: (e as Error).message });
  }
}

async function main() {
  await app.whenReady();
  powerMonitor.on('shutdown', () => app.quit());
  if (process.env.APPIMAGE && app.commandLine.hasSwitch('no-sandbox')) {
    // The AppImage adds that by itself where the system keeps the browser's sandbox from working, as Ubuntu does.
    const detail =
      'The page of the app runs in a sandbox, and this system does not let an AppImage have one. Install the .deb package from the same download page: it brings the rule that allows it.';
    if (testing) throw new Error('This system gives an AppImage no sandbox');
    dialog.showErrorBox('Open-OverLeaf needs the .deb package on this system', detail);
    return app.exit(1);
  }
  guard(() => {
    // Somebody chose Quit after the server had stopped, and then saw that something would be lost. It is saved once the server runs.
    if (keeper.running || seeing) return;
    void seeTo(startOrAsk);
  });
  servePage(keeper);
  await chooseData();
  env = await serverEnv(path.join(resources, 'git'));
  if (!(await startOrAsk())) return app.quit();
  if (quitting) return;

  const newWindow = () => void openWindow('/', settings);
  const daily = lookDailyUnlessTesting();
  setMenu({
    newWindow,
    openZip: () =>
      void dialog
        .showOpenDialog({ properties: ['openFile', 'multiSelections'], filters: [{ name: 'Zip', extensions: ['zip'] }], buttonLabel: 'Open' })
        .then((r) => openZips(r.filePaths)),
    dataDir,
    log: () => keeper.log,
    licences: path.join(resources, 'licences'),
    lookNow: () => void lookNow(),
    looks: () => settings.now.lookForNew !== false,
    setLooks: (on) => {
      settings.save({ lookForNew: on });
      daily();
    },
  });
  if (testing) {
    const ok = await smoke({ out: testing, keeper, settings, resources, env, bringZip, stayAway: (until) => (away = until) });
    process.exitCode = ok ? 0 : 1;
    return app.quit();
  }
  newWindow();
  ready = true;
  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) newWindow();
  });
  await openZips(zips.splice(0));
}

const lookDailyUnlessTesting = () => (testing ? () => {} : lookDaily(settings, (version) => keeper.knowNewer(version)));

if (!testing && !app.requestSingleInstanceLock()) app.exit();
else {
  zips = process.argv
    .slice(1)
    .filter(isZip)
    .map((f) => path.resolve(f));
  app.on('second-instance', (_e, argv, cwd) => {
    const files = argv
      .slice(1)
      .filter(isZip)
      .map((f) => path.resolve(cwd, f));
    const window = front();
    if (window) {
      if (window.isMinimized()) window.restore();
      window.focus();
    } else if (ready) openWindow('/', settings);
    void openZips(files);
  });
  app.on('open-file', (e, file) => {
    e.preventDefault();
    if (isZip(file)) void openZips([file]);
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && ready) app.quit();
  });
  // The windows are closed by now. The server gets the time to save what they sent last.
  app.on('will-quit', (e) => {
    if (quitting) return;
    quitting = true;
    e.preventDefault();
    void keeper.stop().finally(() => app.exit(Number(process.exitCode ?? 0)));
  });
  main().catch((e: Error) => {
    console.error(e);
    if (testing) fs.mkdirSync(testing, { recursive: true });
    if (testing) fs.writeFileSync(path.join(testing, 'result.json'), JSON.stringify({ ok: false, error: String(e.stack) }));
    else dialog.showErrorBox('Open-OverLeaf could not start', String(e.stack ?? e));
    process.exitCode = 1;
    app.exit(1);
  });
}
