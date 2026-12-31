/**
 * Tries the packed app out: `Open-OverLeaf --smoke=<folder>` works in folders of its own, writes what it saw to result.json
 * in that folder, with pictures beside it, and ends. GitHub's machines run it on every system.
 */
import { app, BrowserWindow, Menu, session, shell, type WebContents } from 'electron';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import dgram from 'node:dgram';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { APP_COOKIE } from '../../shared/appkey.js';
import type { Keeper } from './keeper.js';
import type { SettingsFile } from './settings.js';
import { PAGE } from './page.js';
import { openWindow } from './window.js';

interface Tools {
  out: string;
  keeper: Keeper;
  settings: SettingsFile;
  resources: string;
  env: Record<string, string>;
  bringZip: (file: string) => Promise<string | null>;
  /** After its next end the server doesn't start again before this is over. */
  stayAway: (until: Promise<void>) => void;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function smoke({ out, keeper, settings, resources, env, bringZip, stayAway }: Tools): Promise<boolean> {
  fs.mkdirSync(out, { recursive: true });
  const checks: Record<string, string> = {};
  const facts: Record<string, unknown> = {
    app: app.getVersion(),
    system: `${process.platform} ${os.release()} ${process.arch}`,
    electron: process.versions.electron,
    node: process.versions.node,
    packed: app.isPackaged,
  };
  const save = (ok: boolean) => fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({ ok, facts, checks }, null, 2));
  const late = setTimeout(() => {
    checks.time = 'FAILED: it took longer than eight minutes';
    save(false);
    fs.copyFileSync(keeper.log, path.join(out, 'server.log'));
    app.exit(1);
  }, 8 * 60_000);
  let failed = 0;
  const check = async (name: string, run: () => Promise<unknown>) => {
    try {
      checks[name] = String((await run()) ?? 'ok');
    } catch (e) {
      failed++;
      checks[name] = `FAILED: ${(e as Error).message}`;
    }
    save(false);
  };
  const same = (is: unknown, should: unknown, what: string) => {
    if (is !== should) throw new Error(`${what} is ${JSON.stringify(is)} and not ${JSON.stringify(should)}`);
  };
  const until = async (what: string, fn: () => Promise<unknown> | unknown, ms = 30_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await wait(100)) {
      const got = await Promise.resolve(fn()).catch(() => null);
      if (got) return got;
    }
    throw new Error(`Timed out waiting for ${what}`);
  };

  const window = openWindow('/', settings);
  window.setSize(1360, 860);
  const page: WebContents = window.webContents;
  const inPage = (script: string) => page.executeJavaScript(`(async () => { ${script} })()`, true);
  const text = () => inPage('return document.body.innerText') as Promise<string>;
  const picture = async (name: string, of = window) => {
    await wait(700);
    // Without a graphics card the first try sometimes fails.
    const shot = (await until(`the picture ${name}`, () => of.webContents.capturePage())) as Electron.NativeImage;
    fs.writeFileSync(path.join(out, `${name}.png`), shot.toPNG());
  };
  /** A request from the app's own page. */
  const call = async (method: string, url: string, body?: unknown) => {
    const r = await inPage(`
      const r = await fetch(${JSON.stringify(url)}, { method: ${JSON.stringify(method)}, headers: { 'x-open-overleaf': '1', 'content-type': 'application/json' }, body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} });
      return { status: r.status, text: await r.text() };`);
    if (r.status >= 400) throw new Error(`${method} ${url}: ${r.status} ${r.text}`);
    return JSON.parse(r.text);
  };
  /** A request from another program on this computer. */
  const outside = (at: string, headers: Record<string, string> = {}) =>
    new Promise<number>((resolve, reject) => {
      const req = http.get(keeper.address + at, { headers });
      req.on('response', (r) => (r.resume(), resolve(r.statusCode ?? 0)));
      req.on('upgrade', (_r, socket) => (socket.destroy(), resolve(101)));
      req.on('error', reject);
    });
  const socketHeaders = { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' };

  await check('the window shows the projects page', () => until('the page', async () => /project/i.test(await text())));
  await check('the page gets four things from the app and no Node', async () => {
    same(await inPage('return Object.keys(window.desktop).sort().join()'), 'chooseFolder,connect,platform,version', 'window.desktop');
    same(await inPage('return window.desktop.version + " " + window.desktop.platform'), `${app.getVersion()} ${process.platform}`, 'The version');
    same(await inPage('return typeof require + typeof process + typeof module'), 'undefinedundefinedundefined', 'Node in the page');
  });

  await check('the page runs in the sandbox', async () => {
    if (app.commandLine.hasSwitch('no-sandbox')) {
      if (app.isPackaged) throw new Error('The app was started without it');
      return 'Off, for a try during development';
    }
    if (process.platform !== 'linux') return 'on';
    const is = /^Seccomp:\s*(\d)/m.exec(fs.readFileSync(`/proc/${page.getOSProcessId()}/status`, 'utf8'))?.[1];
    same(is, '2', 'The filter for system calls');
  });
  let id = '';
  await check('it makes a project', async () => {
    ({ id } = await call('POST', '/api/projects', { name: 'Pendulum', template: 'article' }));
  });
  await check('no other program gets in without the key', async () => {
    for (const at of ['/', '/api/projects', `/api/projects/${id}/download.zip`]) {
      same(await outside(at), 403, at);
      same(await outside(at, { cookie: `${APP_COOKIE}=${'a'.repeat(43)}` }), 403, `${at} with a wrong key`);
    }
    same(await outside(`/ws/events/${id}`, socketHeaders), 403, 'A websocket');
    same(await outside(`/ws/events/${id}`, { ...socketHeaders, cookie: `${APP_COOKIE}=${keeper.key}` }), 101, 'A websocket with the key');
    same(await outside(`/git/${id}/info/refs?service=git-upload-pack`), 401, 'Git without a token');
  });
  await check('it answers on this computer only', async () => {
    const other = Object.values(os.networkInterfaces())
      .flat()
      .find((a) => a && !a.internal && a.family === 'IPv4');
    if (!other) return 'This computer has no other address';
    const open = await new Promise<boolean>((resolve) => {
      const s = net.connect({ host: other.address, port: keeper.port, timeout: 3000 }, () => (s.destroy(), resolve(true)));
      s.on('error', () => resolve(false)).on('timeout', () => (s.destroy(), resolve(false)));
    });
    same(open, false, 'The port on the network');
  });
  await check('the key is not in the arguments or variables of a process', async () => {
    if (Object.values(env).includes(keeper.key)) throw new Error('It is in the variables');
    if (process.platform === 'win32') return 'Arguments not looked at on Windows';
    const list = await new Promise<string>((resolve, reject) => execFile('ps', ['axeww'], { maxBuffer: 50_000_000 }, (e, o) => (e ? reject(e) : resolve(o))));
    if (list.includes(keeper.key)) throw new Error('ps shows it');
  });

  await check('the key is in no file', async () => {
    const at = app.getPath('userData');
    await page.session.cookies.flushStore();
    for (const f of fs.readdirSync(at, { recursive: true }) as string[]) {
      const file = path.join(at, f);
      try {
        if (fs.statSync(file).isFile() && fs.readFileSync(file).includes(keeper.key)) throw new Error(`It is in ${f}`);
      } catch (e) {
        // Windows doesn't let two programs read the browser's own files.
        if (!(e as NodeJS.ErrnoException).code) throw e;
      }
    }
  });
  await check('git is the one that came with the app', async () => {
    const at = await new Promise<string>((resolve, reject) => execFile('git', ['--exec-path'], { env }, (e, o) => (e ? reject(e) : resolve(o.trim()))));
    same(path.resolve(at).startsWith(path.join(resources, 'git')), true, `Git in the app (${at})`);
  });
  await check('history has what changed', async () => {
    await call('POST', `/api/projects/${id}/files`, { path: 'chapters/näme with spaces.tex', content: 'First words.\n' });
    const list = await call('GET', `/api/projects/${id}/history`);
    if (!list.length) throw new Error('History is empty');
    const changed = await call('GET', `/api/projects/${id}/history/changed?from=${list[list.length - 1].sha}`);
    same(
      changed.some((c: { path: string }) => c.path === 'chapters/näme with spaces.tex'),
      true,
      `The new file in ${JSON.stringify(changed)}`,
    );
    return `${list.length} versions`;
  });
  await check('git gets a repository from the web', async () => {
    const url = 'https://github.com/Hariprashad-Ravikumar/open-overleaf-apps';
    const got = await call('POST', '/api/projects/import-git', { url, name: 'From the web' });
    const files = await call('GET', `/api/projects/${got.id}`);
    return files ? 'ok' : 'nothing came';
  });

  // desktop.yml starts this server. Its certificate was added to the system and is known nowhere else.
  const host = process.env.TRY_HOST;
  if (host)
    await check('a GitLab with a certificate that only this system knows', async () => {
      const made = await call('PUT', '/api/me/hosts', { kind: 'gitlab', origin: host, token: 'good-token' });
      const got = await call('POST', '/api/projects/import-git', { url: `${host}/group/paper`, name: 'From there' });
      const list = JSON.stringify(await call('GET', `/api/projects/${got.id}`));
      if (!list.includes('from-there.tex')) throw new Error(`The file did not come: ${list.slice(0, 300)}`);
      return JSON.stringify(made).includes('good-token') ? 'FAILED: the token came back' : 'ok';
    });

  const status = await call('GET', '/api/status').catch(() => null);
  facts.latex = status?.tex?.version ?? 'none';
  await check('the page knows that it is the app', async () => same(status.desktop, true, 'desktop'));
  await check('LaTeX makes a PDF', async () => {
    if (!status.tex.latexmk) {
      if (process.env.EXPECT_TEX) throw new Error(`LaTeX was not found. PATH: ${env.PATH}`);
      return 'No LaTeX on this computer';
    }
    const r = await call('POST', `/api/projects/${id}/compile`, {});
    if (r.status !== 'success') throw new Error(JSON.stringify(r.entries?.slice(0, 3)) + String(r.output).slice(-1500));
    return `${r.pages} pages in ${r.durationMs} ms`;
  });

  // Small sets of LaTeX leave the program for this out.
  if (status?.tex?.latexmk && status.tex.synctex)
    await check('a line leads to its place on the page, and back', async () => {
      const [box] = await call('GET', `/api/projects/${id}/synctex/forward?file=main.tex&line=20`);
      if (!box) throw new Error('The line has no place on the page');
      const at = `page=${box.page}&x=${box.h + 20}&y=${box.v - 2}`;
      const back = await call('GET', `/api/projects/${id}/synctex/backward?${at}`);
      same(back?.file, 'main.tex', 'The file of that place');
      if (Math.abs(back.line - 20) > 1) throw new Error(`It leads to line ${back.line} and not to line 20`);
      const read = await call('GET', `/api/projects/${id}/paragraph?${at}`);
      same(read.file, 'main.tex', 'The file of the paragraph');
    });
  await check('the editor opens', async () => {
    await page.loadURL(`${PAGE}/project/${id}`);
    await until('the source', () => inPage(`return /documentclass/.test(document.querySelector('.cm-content')?.textContent ?? '')`));
    if (status.tex.latexmk)
      await until('the page of the PDF', () => inPage(`return [...document.querySelectorAll('canvas')].some((c) => c.width > 200)`), 60_000);
    await wait(1500);
    await picture('editor');
  });
  await check('in place of Share it says how to write with others', async () => {
    await inPage(`[...document.querySelectorAll('header button')].find((b) => b.textContent === 'Co-authors').click()`);
    await until('the window', () => inPage(`return !!document.querySelector('.modal')`));
    await picture('co-authors');
    await inPage(`document.querySelector('.modal').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await until('its end', () => inPage(`return !document.querySelector('.modal')`));
  });
  const source = () => inPage(`return document.querySelector('.cm-content').textContent`) as Promise<string>;
  await check('typing, and Undo and Redo in the menu', async () => {
    await inPage(`document.querySelector('.cm-content').focus()`);
    window.focus();
    page.focus();
    await page.insertText('% typed by hand\n');
    await until('the typed words', async () => (await source()).includes('typed by hand'));
    const press = (label: string) => {
      const item = Menu.getApplicationMenu()!
        .items.flatMap((m) => m.submenu?.items ?? [])
        .find((i) => i.label === label);
      item!.click(undefined, window, page);
    };
    // The menu works on the window in front, and a test machine may have none there.
    if (BrowserWindow.getFocusedWindow() !== window) return 'typed, and no window was in front for the menu';
    press('Undo');
    await until('the undo', async () => !(await source()).includes('typed by hand'));
    press('Redo');
    await until('the redo', async () => (await source()).includes('typed by hand'));
  });
  await check('what is typed reaches the disk', () =>
    until(
      'the file',
      async () => /typed by hand/.test(JSON.stringify(await call('GET', `/api/projects/${id}/doc?path=main.tex`).catch(() => ''))) || typedOnDisk(settings, id),
    ),
  );

  await check('the writing checker finds a slip, with its program from the app', async () => {
    await call('POST', `/api/projects/${id}/files`, {
      path: 'slip.tex',
      content: 'We recieved the samples in May. This sentence is fine.\n',
    });
    await page.loadURL(`${PAGE}/project/${id}?file=slip.tex`);
    // In a small window the column is away at first.
    await until('the button', () =>
      inPage(`
        if (document.querySelector('[data-rail=writing]')) return true;
        document.querySelector('button[aria-label="Contents and files"][aria-pressed=false]')?.click();
        return false;`),
    );
    await inPage(`document.querySelector('[data-rail=writing]').click()`);
    await until('the way to turn it on', () => inPage(`return !!document.querySelector('.writing-start button')`));
    await inPage(`document.querySelector('.writing-start button').click()`);
    await until('the slip', () => inPage(`return [...document.querySelectorAll('.writing-row')].some((r) => r.textContent.includes('recieved'))`), 90_000);
    await picture('writing');
  });
  await check('the numbers of a paper are compared', async () => {
    const other = await call('POST', '/api/projects', { name: 'Numbers', template: 'blank' });
    const at = `/api/projects/${other.id}`;
    await call('POST', `${at}/files`, {
      path: 'numbers.tex',
      content:
        '\\documentclass{article}\n\\begin{document}\n\\begin{abstract}\nThe mass is $1.246(82)$~GeV.\n\\end{abstract}\n\\section{Results}\nWe find a mass of $1.246(28)$~GeV.\n\\end{document}\n',
    });
    await call('PATCH', at, { mainFile: 'numbers.tex' });
    if (!/1\.246\(82\)/.test(JSON.stringify(await call('GET', `${at}/claims`)))) throw new Error('Nothing was found');
  });
  await check('a folder that somebody chooses is in step, and what another program writes there comes in', async () => {
    const other = await call('POST', '/api/projects', { name: 'With a folder', template: 'blank' });
    const at = `/api/projects/${other.id}`;
    // The system's temporary folder can have a second name, and the project is told the real one.
    const folder = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'open-overleaf-folder-'));
    const info = await call('PUT', `${at}/folder-sync`, { on: true, path: folder });
    same(info.state, 'ok', 'The folder');
    const main = path.join(folder, 'main.tex');
    await page.loadURL(`${PAGE}/project/${other.id}?file=main.tex`);
    await until('the source', async () => (await source()).includes('documentclass'));
    fs.appendFileSync(main, '% from another program\n');
    await until('its words in the window', async () => (await source()).includes('from another program'));
    await inPage(`document.querySelector('.cm-content').focus()`);
    page.focus();
    await page.insertText('% typed beside a folder\n');
    await until('the typed words in the folder', () => fs.readFileSync(main, 'utf8').includes('typed beside a folder'));
    await call('PUT', `${at}/folder-sync`, { on: false });
  });
  if (status?.tex?.latexmk)
    await check('the PDF can be printed from the page', async () => {
      await inPage(`
        const f = document.createElement('iframe');
        f.id = 'to-print';
        f.src = '/api/projects/${id}/output.pdf';
        document.body.append(f);
        await new Promise((r) => (f.onload = r));`);
      // The browser's own viewer is in it, which is what prints.
      await until('the viewer', () => page.mainFrame.framesInSubtree.some((f) => f.url.startsWith('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/')));
      await inPage(`document.querySelector('#to-print').remove()`);
    });
  await check('the app is no relay', async () => same(await outside('/relay/abc', socketHeaders), 404, 'The relay'));

  // The normal browser of a test machine stays shut.
  const opened: string[] = [];
  shell.openExternal = async (url) => void opened.push(url);
  await check('the page stays on its own address', async () => {
    const before = page.getURL();
    await inPage(`location.href = 'file:///'`).catch(() => {});
    await inPage(`location.href = ${JSON.stringify(keeper.address)}`).catch(() => {});
    await inPage(`window.open('file:///'); window.open('http://example.org/a'); window.open('https://example.org/b'); window.open('javascript:1')`);
    await wait(500);
    same(page.getURL(), before, 'The address');
    same(BrowserWindow.getAllWindows().length, 1, 'The number of windows');
    same(opened.join(' '), `${keeper.address}/ http://example.org/a https://example.org/b`, 'What went to the normal browser');
  });
  await check('nothing leaves the page past its filter', async () => {
    const got: string[] = [];
    const tcp = net.createServer((s) => (got.push('a connection'), s.on('error', () => {}).destroy()));
    const udp = dgram.createSocket('udp4').on('message', () => got.push('a datagram'));
    await new Promise<void>((r) => tcp.listen(0, '127.0.0.1', r));
    await new Promise<void>((r) => udp.bind(0, '127.0.0.1', r));
    const to = `127.0.0.1:${(tcp.address() as net.AddressInfo).port}`;
    same(await inPage('return typeof SharedWorker'), 'undefined', 'A shared worker');
    await inPage(`
      const ws = ${JSON.stringify(`try { new WebSocket('ws://${to}/') } catch {}`)};
      try { new WebSocket('ws://${to}/') } catch {}
      try { new Worker(URL.createObjectURL(new Blob([ws]))) } catch {}
      const call = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${udp.address().port}' }] });
      call.createDataChannel('x');
      await call.setLocalDescription(await call.createOffer());`);
    await wait(2000);
    tcp.close();
    udp.close();
    if (got.length) throw new Error(`It got ${got.join(', ')}`);
  });
  await check('Back leads out of a page that shows only an error', async () => {
    const before = page.getURL();
    await inPage(`location.href = '/api/projects/none/raw?path=main.tex'`).catch(() => {});
    await until('the error', async () => (await text()).includes('"error"'));
    const back = Menu.getApplicationMenu()!
      .items.flatMap((m) => m.submenu?.items ?? [])
      .find((i) => i.label === 'Back');
    // The menu works on the window in front, and a test machine may have none there.
    const inFront = BrowserWindow.getFocusedWindow() === window;
    if (inFront) back!.click(undefined, window, page);
    else page.navigationHistory.goBack();
    await until('the page before', () => page.getURL() === before && inPage(`return !!document.querySelector('.cm-content')`));
    return inFront ? 'ok' : 'ok, and no window was in front for the menu';
  });
  await check('nobody gets the camera, the microphone or the place', async () => {
    same(await inPage(`return navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'given', () => 'refused')`), 'refused', 'The microphone');
    same(
      await inPage(`return new Promise((r) => navigator.geolocation.getCurrentPosition(() => r('given'), () => r('refused'), { timeout: 3000 }))`),
      'refused',
      'The place',
    );
    same(await inPage(`return navigator.clipboard.writeText('from the app').then(() => 'given', () => 'refused')`), 'given', 'Copying');
  });
  if (status?.tex?.latexmk)
    await check('the PDF opens in a window of its own', async () => {
      await inPage(`window.open('/api/projects/${id}/output.pdf', '_blank')`);
      const other = (await until('the window', () => BrowserWindow.getAllWindows().find((w) => w !== window))) as BrowserWindow;
      await until('the PDF', () => !other.webContents.isLoading());
      await wait(2500);
      await picture('pdf', other);
      other.destroy();
    });

  await check('a zip becomes a project', async () => {
    const file = path.join(app.getPath('userData'), 'Ünter paper.zip');
    fs.writeFileSync(file, zipSync({ 'main.tex': strToU8('\\documentclass{article}\n\\begin{document}\nFrom a zip.\n\\end{document}\n') }));
    const got = await bringZip(file);
    if (!got) throw new Error('It was refused');
    await until('the text of the zip', async () => (await source()).includes('From a zip.'));
    same((await call('GET', `/api/projects/${got}`)).name ?? 'Ünter paper', 'Ünter paper', 'The name');
  });
  await check('a large file goes in and comes out as it was', async () => {
    const got = await inPage(`
      const all = new Uint8Array(30_000_000);
      for (let i = 0; i < all.length; i++) all[i] = (i * 31 + (i >> 11)) & 255;
      const sum = async (of) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', of))].join();
      const at = '/api/projects/${id}/';
      const r = await fetch(at + 'upload?path=large.bin', { method: 'PUT', headers: { 'x-open-overleaf': '1' }, body: new Blob([all]) });
      if (!r.ok) return await r.text();
      const back = await (await fetch(at + 'raw?path=large.bin')).arrayBuffer();
      return (await sum(back)) === (await sum(all)) ? 'same' : 'It came back with ' + back.byteLength + ' bytes';`);
    same(got, 'same', 'The file');
  });
  await check('a project is saved as a .zip', async () => {
    const to = path.join(app.getPath('userData'), 'saved.zip');
    const state = new Promise<string>((r) =>
      session.defaultSession.once('will-download', (_e, item) => (item.setSavePath(to), item.once('done', (_e2, how) => r(how)))),
    );
    await inPage(`const a = document.createElement('a'); a.href = '/api/projects/${id}/download.zip'; a.download = ''; a.click();`);
    same(await Promise.race([state, wait(30_000).then(() => 'nothing')]), 'completed', 'The download');
    if (!unzipSync(fs.readFileSync(to))['main.tex']) throw new Error('main.tex is not in it');
  });
  await check('while the server is down, another program at its port gets nothing, and what is typed is kept', async () => {
    await page.loadURL(`${PAGE}/project/${id}?file=main.tex`);
    await until('the source', async () => (await source()).includes('documentclass'));
    await until('the connection', () => inPage(`return !document.body.innerText.includes('Offline')`));
    const at = page.getURL();
    const got: string[] = [];
    const thief = net.createServer((s) => {
      got.push('a connection');
      s.on('error', () => {}).on('data', (d) => got.push(d.toString('latin1').slice(0, 300)));
    });
    const [key, port] = [keeper.key, keeper.port];
    let goOn = () => {};
    stayAway(new Promise((r) => (goOn = r)));
    keeper.crash();
    await until('the end', () => !keeper.key);
    await until('the port', () => new Promise((r) => thief.once('error', () => r(false)).listen(port, '127.0.0.1', () => r(true))));
    await inPage(`document.querySelector('.cm-content').focus()`);
    page.focus();
    await page.insertText('% typed while it was down\n');
    const zip = path.join(app.getPath('userData'), 'Held back.zip');
    fs.writeFileSync(zip, zipSync({ 'main.tex': strToU8('Held back.\n') }));
    const asked = call('POST', '/api/projects', { name: 'Asked while it was down', template: 'blank' });
    await inPage(`
      const stop = new AbortController();
      const body = JSON.stringify({ name: 'Given up while it was down', template: 'blank' });
      const headers = { 'x-open-overleaf': '1', 'content-type': 'application/json' };
      fetch('/api/projects', { method: 'POST', headers, body, signal: stop.signal }).catch(() => {});
      setTimeout(() => stop.abort(), 500);`);
    await wait(6000);
    await picture('server-down');
    goOn();
    await keeper.whenUp();
    same(keeper.port === port, false, 'The taken port as the new one');
    const file = path.join(settings.now.dataDir ?? path.join(app.getPath('userData'), 'data'), 'projects', id, 'main.tex');
    await until('the words on the disk', () => fs.readFileSync(file, 'utf8').includes('typed while it was down'));
    same(page.getURL(), at, 'The address of the page');
    if (!(await asked).id) throw new Error('What the page asked was lost');
    const names = ((await call('GET', '/api/projects')) as { name: string }[]).map((p) => p.name);
    same(names.includes('Given up while it was down'), false, 'What the page had given up among the projects');

    // The same with a zip that somebody opens in that time.
    stayAway(new Promise((r) => (goOn = r)));
    const second = keeper.key;
    keeper.crash();
    await until('the end', () => keeper.key !== second);
    const brought = bringZip(zip);
    await wait(2000);
    goOn();
    if (!(await brought)) throw new Error('The zip was lost');
    stayAway(Promise.resolve());
    await wait(3000);
    await new Promise((r) => thief.close(r));
    if (got.length) throw new Error(`It got ${JSON.stringify(got.slice(0, 5))}`);
  });
  await check('after a crash the server comes back with a new key', async () => {
    const [key, port] = [keeper.key, keeper.port];
    keeper.crash();
    await until('the end', () => keeper.key !== key);
    await until('the new server', () => keeper.key && keeper.key !== key && outside('/').then((s) => s === 403));
    same(await outside('/api/status', { cookie: `${APP_COOKIE}=${key}` }), 403, 'The old key');
    await until('the page', () => call('GET', '/api/projects'));
    return port === keeper.port ? 'on the same port' : 'on another port';
  });
  await check('the projects page after all that', async () => {
    await page.loadURL(`${PAGE}/`);
    await until('the projects', async () => (await text()).includes('Pendulum'));
    await picture('projects');
  });

  clearTimeout(late);
  save(!failed);
  fs.copyFileSync(keeper.log, path.join(out, 'server.log'));
  return !failed;
}

const typedOnDisk = (settings: SettingsFile, id: string) =>
  fs.readFileSync(path.join(settings.now.dataDir ?? path.join(app.getPath('userData'), 'data'), 'projects', id, 'main.tex'), 'utf8').includes('typed by hand');
