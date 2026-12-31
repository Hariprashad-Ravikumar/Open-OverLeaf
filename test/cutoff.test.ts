/** The server is cut off and comes back without the last moments of typing. The windows still have them, and each brings its own. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import { ApiError } from '../client/src/api.js';
import { docLink } from '../client/src/live.js';
import { memoryStore } from '../client/src/local/store.js';
import { Texts, type OpenText } from '../client/src/texts.js';
import { start } from '../server/src/index.js';
import { applyTracked, listChanges } from '../shared/tracking.js';
import { client, signedIn, sleep, tempDirSync, waitFor, type Client } from './helpers.js';

const port = 20000 + Math.floor(Math.random() * 20000);
const base = `http://127.0.0.1:${port}`;
const dataDir = tempDirSync();
let srv: Awaited<ReturnType<typeof start>>;
const up = async () => (srv = await start({ port, host: '127.0.0.1', dataDir, snapshotMinutes: 60 } as any));
const made: Texts[] = [];
after(async () => {
  for (const t of made) await t.forget();
  await srv.stop();
});

/** Someone with the file open in a real editor's text, who can lose their line. */
async function person(c: Client, id: string) {
  const line = { up: true, open: [] as WebSocket[] };
  const me = (await c.call('GET', '/api/me')).user;
  class Line extends WebSocket {
    constructor(url: string, protocols?: string | string[]) {
      super(line.up ? url : 'ws://127.0.0.1:9', protocols, { headers: { cookie: c.cookie } });
      this.on('error', () => {});
      line.open.push(this);
    }
  }
  const get = (url: string) =>
    c.call('GET', url).catch((e) => {
      throw new ApiError(String(e.message), line.up ? (e.status ?? 0) : 0);
    });
  const log: string[] = [];
  const texts = new Texts(
    memoryStore(),
    {
      find: (p, file, d) => get(`/api/projects/${p}/doc?path=${file}${d ? `&doc=${d}` : ''}`),
      link: (p, d, ydoc) => docLink(`${base.replace('http', 'ws')}/ws/doc`, p, d, ydoc, { WebSocketPolyfill: Line, maxBackoffTime: 200 }),
      mine: async () => [id],
    },
    { user: me, onStranded: async () => (log.push('stranded'), true) },
  );
  made.push(texts);
  const s = { line, log, me, now: null as OpenText | null, text: () => s.now?.ytext.toString() ?? '' };
  const open = async () => {
    s.now = await texts.open(id, 'main.tex', { onAgain: (refused) => (log.push(refused ? 'refused' : 'again'), void open()) });
  };
  await open();
  return s;
}

async function table(edRole = 'editor') {
  await up();
  const ada = fs.existsSync(path.join(dataDir, 'known')) ? client(base) : await signedIn(base, 'ada');
  if (!ada.cookie) await ada.call('POST', '/api/login', { username: 'ada', password: 'correct horse' });
  else {
    fs.writeFileSync(path.join(dataDir, 'known'), '');
    for (const username of ['ed', 'rae']) await ada.call('POST', '/api/admin/users', { username, name: username, password: 'correct horse' });
  }
  const { id } = await ada.call('POST', '/api/projects', { name: 'Paper' });
  await ada.call('PUT', `/api/projects/${id}/upload?path=main.tex`, 'ED:\n\nRAE:\n\nThe end.\n', true);
  await ada.call('POST', `/api/projects/${id}/members`, { username: 'ed', role: edRole });
  await ada.call('POST', `/api/projects/${id}/members`, { username: 'rae', role: 'reviewer' });
  const ed = await person(await signedIn(base, 'ed', false), id);
  const rae = await person(await signedIn(base, 'rae', false), id);
  await sleep(300);
  const state = [path.join(dataDir, 'state', id), path.join(dataDir, 'projects', id, 'main.tex')];
  const old = path.join(dataDir, `old-${id}`);
  state.forEach((s, i) => fs.cpSync(s, `${old}-${i}`, { recursive: true }));
  /** Everything since `table` is gone from the server's disk. */
  const cut = async () => {
    // A server that is cut off says nothing more. One that stops in its own time would still answer that it has everything.
    const before = [ed, rae].map((p) => p.line.up);
    for (const { line } of [ed, rae]) {
      line.up = false;
      for (const ws of line.open.splice(0)) ws.terminate();
    }
    await srv.stop();
    state.forEach((s, i) => (fs.rmSync(s, { recursive: true }), fs.cpSync(`${old}-${i}`, s, { recursive: true })));
    await up();
    [ed, rae].forEach((p, i) => (p.line.up = before[i]));
  };
  const onDisk = () => fs.readFileSync(state[1], 'utf8');
  return { ada, id, ed, rae, cut, onDisk };
}
type Person = Awaited<ReturnType<typeof person>>;
const suggest = (p: Person, before: string, insert: string) =>
  p.now!.ydoc.transact(() => {
    const at = p.text().indexOf(before);
    applyTracked(p.now!.ydoc, [{ from: at, to: at, insert }], p.me);
  }, 'typing');

test('a reviewer who is back first does not bring the words of an editor along as their own', async () => {
  const { ed, rae, cut, onDisk } = await table();
  for (const w of ['one', 'two', 'three']) {
    ed.now!.ytext.insert(ed.text().indexOf('\n'), ` ${w}`);
    suggest(rae, '\n\nThe end', ` ${w.toUpperCase()}`);
    await sleep(60);
  }
  await waitFor(() => rae.text().includes('one two three') && ed.text().includes('ONE TWO THREE'));
  ed.line.up = false;
  await cut();
  await sleep(2500);
  suggest(rae, '\n\nThe end', ' FOUR');
  ed.line.up = true;
  const want = 'ED: one two three\n\nRAE: ONE TWO THREE FOUR\n\nThe end.\n';
  await waitFor(() => onDisk() === want, 20_000).catch(() => assert.equal(onDisk(), want));
  await waitFor(() => rae.text() === want && ed.text() === want);
  assert.deepEqual(rae.log, [], 'nothing was refused as far as they can see');
  await waitFor(() => !rae.now!.unsent);
  await srv.stop();
});

test('when the others do not come back, only the reviewer’s own words go in', async () => {
  const { ed, rae, cut, onDisk } = await table();
  ed.now!.ytext.insert(ed.text().indexOf('\n'), ' one');
  await waitFor(() => rae.text().includes('one'));
  suggest(rae, '\n\nThe end', ' ONE');
  await waitFor(() => ed.text().includes('ONE'));
  ed.line.up = false;
  await cut();
  const mine = 'ED:\n\nRAE: ONE\n\nThe end.\n';
  await waitFor(() => onDisk() === mine, 30_000).catch(() => assert.equal(onDisk(), mine));
  assert.ok(!rae.log.includes('refused') && !rae.log.includes('stranded'), rae.log.join());
  assert.equal(listChanges(rae.now!.ydoc).length, 1);
  ed.line.up = true;
  await waitFor(() => /^ED: one\n/.test(onDisk()), 10_000);
});
