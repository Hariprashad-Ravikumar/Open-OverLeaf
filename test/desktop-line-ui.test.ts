/** The page in the desktop app reaches its server over the app's own line, never over an address. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { client, startServer } from './helpers.js';
import { bundleClient } from './ui-bundle.js';
import { openPage, type Page } from './ui-page.js';
import { socket } from '../desktop/src/line.js';
import { lineTo } from './line-to.js';

const KEY = 'k'.repeat(43);
const cookie = `ool_desktop=${KEY}`;
let srv: Awaited<ReturnType<typeof startServer>>;
let code: string;
let id: string;
let page: Page;
/** Websockets that were opened to an address. */
let toAddress = 0;
type Socket = ReturnType<typeof socket>;
const lines = new Set<Socket>();
/** While the server is away, what the page asks for waits here, as in desktop/src/page.ts. */
let away: (() => void)[] | null = null;

const open = (at: string) => {
  const app = lineTo(srv.server, KEY);
  page = openPage(srv.base, code, at, cookie, (w) => {
    w.WebSocket = class {
      static OPEN = 1;
      constructor(url: string) {
        toAddress++;
        throw new Error(`A websocket to ${url}`);
      }
    };
    const connect = (way: string, hear: (what: unknown) => void) => {
      let ws: Socket | undefined;
      const go = () => {
        const s = (ws = socket(app, way));
        lines.add(s);
        s.on('open', () => hear({ open: true }));
        s.on('message', (data: Buffer, binary) => hear({ data: binary ? w.Uint8Array.from(data) : data.toString() }));
        s.on('error', () => {});
        s.on('close', (closed, reason) => {
          lines.delete(s);
          hear({ closed, reason: String(reason) });
        });
      };
      if (away) away.push(go);
      else go();
      return { send: (data: string | Uint8Array) => ws!.send(typeof data === 'string' ? data : Uint8Array.from(data)), close: () => ws?.close() };
    };
    w.desktop = { chooseFolder: async () => null, connect, version: '0.3.0', platform: 'linux' };
  });
};

before(async () => {
  srv = await startServer({ singleUser: true, localGit: true, key: KEY });
  ({ id } = await client(srv.base, cookie).call('POST', '/api/projects', { name: 'Pendulum', template: 'blank' }));
  code = await bundleClient();
});
after(async () => {
  page.close();
  await srv.stop();
});

test('what is typed while the server is away arrives when it is back, and no websocket goes to an address', async () => {
  open(`/project/${id}?file=main.tex`);
  const view = await page.until(() => page.w.__oolView, 'the editor');
  await page.until(() => view.state.doc.toString().includes('documentclass'), 'the source');
  const onDisk = (words: string) => fs.readFileSync(path.join(srv.dataDir, 'projects', id, 'main.tex'), 'utf8').includes(words);
  const type = (insert: string) => view.dispatch({ changes: { from: 0, insert }, userEvent: 'input.type' });
  const says = () => /No connection to the server/.test(page.w.document.body.textContent);
  type('% with a connection\n');
  await page.until(() => onDisk('with a connection'), 'the first words on the disk');

  away = [];
  for (const ws of lines) ws.terminate();
  await page.until(says, 'the line that says so');
  type('% without one\n');
  await page.until(() => away!.length >= 2, 'the two that wait');
  assert.ok(!onDisk('without one'));
  const waiting = away;
  away = null;
  for (const go of waiting) go();
  await page.until(() => onDisk('without one'), 'the words on the disk');
  await page.until(() => !says(), 'the end of that line');
  assert.equal(toAddress, 0);
});
