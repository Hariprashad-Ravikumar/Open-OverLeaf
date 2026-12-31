/** What others put into a project on a server, and the folder that it is in step with. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { join, leaveAll } from './live.js';
import { client, signedIn, startServer, tempDirSync, waitFor } from './helpers.js';

const root = tempDirSync('ool-shared-');
let srv: Awaited<ReturnType<typeof startServer>>;
let ada: ReturnType<typeof client>;
let bo: ReturnType<typeof client>;
before(async () => {
  srv = await startServer({ syncDir: root });
  srv.core.folders.stop();
  ada = await signedIn(srv.base, 'ada');
  await ada.call('POST', '/api/admin/users', { username: 'bo', name: 'Bo', password: 'correct horse' });
  bo = await signedIn(srv.base, 'bo', false);
});
after(async () => {
  leaveAll();
  await srv.stop();
});

async function paper(name: string) {
  const { id } = await ada.call('POST', '/api/projects', { name, template: 'blank' });
  return project(ada, id);
}
function project(who: ReturnType<typeof client>, id: string) {
  const at = `/api/projects/${id}`;
  const info = async () => (await who.call('GET', at)).folderSync;
  const dir = async () => path.join(root, (await info()).folder);
  return {
    id,
    at,
    info,
    dir,
    on: () => who.call('PUT', `${at}/folder-sync`, { on: true }),
    add: (file: string, content: string, by = who) => by.call('POST', `${at}/files`, { path: file, content }),
    sync: () => srv.core.folders.sync(id),
    files: async () => {
      const at = await dir();
      const all = (fs.readdirSync(at, { recursive: true }) as string[]).filter((f) => fs.statSync(path.join(at, f)).isFile());
      return all.map((f) => f.replaceAll('\\', '/')).sort();
    },
    read: async (f: string) => fs.readFileSync(path.join(await dir(), f), 'utf8'),
  };
}

test('files of a project alone all go to the folder, and those of a shared one when a paper needs them', async () => {
  const p = await paper('Alone');
  await p.add('plot.py', 'mine\n');
  await p.add('latexmkrc', 'mine\n');
  await p.on();
  assert.deepEqual(await p.files(), ['latexmkrc', 'main.tex', 'plot.py']);
  await ada.call('POST', `${p.at}/members`, { username: 'bo', role: 'editor' });
  for (const f of ['.vscode/tasks.json', 'auto/main.el', 'figures/HEAD', 'figures/config', 'new.py', 'my.sty', 'data/a.csv']) await p.add(f, 'Bo\n', bo);
  const doc = await join(bo, p.id, 'latexmkrc');
  doc.text.insert(0, 'evil\n');
  await waitFor(() => fs.readFileSync(path.join(srv.config.dataDir, 'projects', p.id, 'latexmkrc'), 'utf8').startsWith('evil'));
  await bo.call('DELETE', `${p.at}/files?path=plot.py`);
  await p.sync();
  const now = ['data/a.csv', 'latexmkrc', 'main.tex', 'my.sty', 'plot.py'];
  const apart = ['.vscode/tasks.json', 'auto/main.el', 'figures/HEAD', 'figures/config', 'latexmkrc', 'new.py'];
  assert.deepEqual(await p.files(), now);
  assert.equal(await p.read('latexmkrc'), 'mine\n');
  assert.deepEqual((await p.info()).apart, apart);
  assert.equal((await p.info()).state, 'ok');
  // Bo is gone, and what they left is still what somebody else left.
  const { id: him } = (await ada.call('GET', `${p.at}/members`)).find((m: any) => m.username === 'bo');
  await ada.call('DELETE', `${p.at}/members/${him}`);
  await p.sync();
  assert.deepEqual(await p.files(), now);
  // Turned off and on, which begins with a new folder, and in a copy, and in a copy of that.
  await ada.call('PUT', `${p.at}/folder-sync`, { on: false });
  await p.on();
  assert.deepEqual(await p.files(), ['data/a.csv', 'main.tex', 'my.sty']);
  let from = p;
  for (let i = 0; i < 2; i++) {
    from = project(ada, (await ada.call('POST', `${from.at}/copy`, { name: `Copy ${i}` })).id);
    await from.on();
    assert.deepEqual(await from.files(), ['data/a.csv', 'main.tex', 'my.sty']);
  }
  // And in a project that takes one of these files from there.
  const q = await paper('Takes');
  await q.on();
  await ada.call('POST', `${q.at}/links`, { kind: 'project', project: from.id, file: 'latexmkrc', path: 'latexmkrc' });
  await q.sync();
  assert.deepEqual(await q.files(), ['main.tex']);
});

test('a guest who edited, and then the link is turned off', async () => {
  const p = await paper('Guest');
  await p.add('latexmkrc', 'mine\n');
  await p.on();
  const link = await ada.call('POST', `${p.at}/share-links`, { role: 'editor', guests: true });
  const guest = client(srv.base);
  await guest.call('POST', `/api/join/${link.token}/guest`, { name: 'Eve' });
  await p.add('fig.tikz', 'x\n', guest);
  for (const f of ['auto/main.el', '_vimrc', '.hg/hgrc', 'figures/config', '.circleci/config.yml'])
    await assert.rejects(p.add(f, 'x', guest), /With a link you can change/);
  await assert.rejects(guest.call('DELETE', `${p.at}/files?path=latexmkrc`), /With a link/);
  await ada.call('DELETE', `${p.at}/share-links/${link.token}`);
  await p.add('later.py', 'x\n');
  await p.sync();
  assert.deepEqual(await p.files(), ['fig.tikz', 'latexmkrc', 'main.tex']);
  // Who only reads changes nothing about it.
  const r = await paper('Read');
  await r.add('plot.py', 'mine\n');
  await ada.call('POST', `${r.at}/members`, { username: 'bo', role: 'viewer' });
  await r.on();
  assert.deepEqual(await r.files(), ['main.tex', 'plot.py']);
});
