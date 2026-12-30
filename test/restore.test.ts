/** Suggestions belong to the text they were made in: what happens to them when that text goes. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, signedIn, waitFor, type Client } from './helpers.js';
import { disk, join, leaveAll } from './live.js';
import { listChanges } from '../shared/tracking.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
const P = (id: string, rest: string) => `/api/projects/${id}${rest}`;
const project = async (files: Record<string, string> = {}) => {
  const { id } = await ada.call('POST', '/api/projects', { name: 'Paper' });
  for (const [f, t] of Object.entries(files)) await ada.call('PUT', P(id, `/upload?path=${f}`), t, true);
  return id as string;
};
const newest = async (id: string) => (await ada.call('GET', P(id, '/history')))[0].sha;
const suggest = (id: string, query: string, replacement: string) => ada.call('POST', P(id, '/replace'), { query, replacement, suggest: true });
const changes = (id: string) => ada.call('GET', P(id, '/changes'));
const onDesk = async (id: string) => (await ada.call('GET', '/api/projects')).find((p: any) => p.id === id).suggestions;

before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
});
after(async () => {
  leaveAll();
  await srv.stop();
});

for (const open of [true, false])
  test(`going back to a version leaves no suggestions behind in ${open ? 'open' : 'closed'} files`, async () => {
    const id = await project({ 'a.tex': 'The quick brown fox jumps.\n', 'b.tex': 'Red.\n' });
    const sha = await newest(id);
    await suggest(id, 'quick brown ', '');
    await suggest(id, 'Red', 'Blue');
    await ada.call('POST', P(id, '/files'), { path: 'new.tex', content: 'Some words.\n' });
    await suggest(id, 'words', 'other words');
    assert.equal((await changes(id)).length, 3);
    await waitFor(async () => (await onDesk(id)) === 3);
    const live = open ? await join(ada, id, 'a.tex') : null;
    if (!open) srv.core.docs.sweep();
    await ada.call('POST', P(id, '/history/restore'), { sha });
    assert.equal(disk(srv.dataDir, id).read('a.tex'), 'The quick brown fox jumps.\n');
    assert.deepEqual(await changes(id), []);
    assert.equal(await onDesk(id), 0);
    if (live) {
      await waitFor(() => live.text.toString() === 'The quick brown fox jumps.\n');
      assert.deepEqual(listChanges(live.doc), []);
    }
    // A new file of the same name starts without them.
    await ada.call('POST', P(id, '/files'), { path: 'new.tex', content: 'Some words.\n' });
    assert.deepEqual(listChanges((await join(ada, id, 'new.tex')).doc), []);
  });

test('a file that is the same in both versions keeps its suggestions', async () => {
  const id = await project({ 'a.tex': 'One two.\n', 'b.tex': 'Red.\n' });
  await suggest(id, 'two', '2');
  const sha = await newest(id);
  await ada.call('PUT', P(id, '/upload?path=b.tex'), 'Blue.\n', true);
  await ada.call('POST', P(id, '/history/restore'), { sha });
  assert.equal(disk(srv.dataDir, id).read('b.tex'), 'Red.\n');
  assert.deepEqual(await changes(id), [{ path: 'a.tex', count: 1 }]);
  await ada.call('POST', P(id, '/history/restore'), { sha: (await ada.call('GET', P(id, '/history'))).at(-1).sha, path: 'main.tex' });
  assert.deepEqual(await changes(id), [{ path: 'a.tex', count: 1 }]);
});

test('suggestions left over from a file that is gone are not counted, and a new file does not inherit them', async () => {
  const id = await project({ 'a.tex': 'One two.\n' });
  await suggest(id, 'two', '2');
  await waitFor(async () => (await onDesk(id)) === 1);
  srv.core.docs.sweep();
  // As a sync of an older version left it.
  const { default: fs } = await import('node:fs');
  fs.renameSync(disk(srv.dataDir, id).at('a.tex'), disk(srv.dataDir, id).at('b.tex'));
  assert.deepEqual(await changes(id), []);
  assert.equal(await onDesk(id), 0);
  await ada.call('PUT', P(id, '/upload?path=a.tex'), 'One 2.\n', true);
  assert.deepEqual(listChanges((await join(ada, id, 'a.tex')).doc), []);
});

test('renaming a folder takes along what is in it, and nothing of a folder with a similar name', async () => {
  const files = ['ch_1/a.tex', 'chx1/a.tex', 'CH_1/a.tex', 'Fig/a.tex', 'fig/a.tex'];
  const id = await project(Object.fromEntries(files.map((f) => [f, `In ${f}\n`])));
  await ada.call('POST', '/api/admin/users', { username: 'bob', name: 'Bob', password: 'correct horse' });
  const bob = await signedIn(srv.base, 'bob', false);
  await ada.call('POST', P(id, '/members'), { username: 'bob', role: 'editor' });
  for (const file of files) {
    const { note } = await ada.call('POST', P(id, '/notes'), { file, line: 1, body: file });
    await bob.call('POST', P(id, '/comments'), { threadId: note.id, body: file });
  }
  await ada.call('POST', P(id, '/rename'), { from: 'ch_1', to: 'intro' });
  await ada.call('POST', P(id, '/rename'), { from: 'Fig', to: 'pics' });
  const want = { 'ch_1/a.tex': 'intro/a.tex', 'chx1/a.tex': 'chx1/a.tex', 'CH_1/a.tex': 'CH_1/a.tex', 'Fig/a.tex': 'pics/a.tex', 'fig/a.tex': 'fig/a.tex' };
  assert.deepEqual(Object.fromEntries((await ada.call('GET', P(id, '/comments'))).map((c: any) => [c.body, c.file])), want);
  const waiting = srv.db.prepare('SELECT text, file FROM waiting WHERE project_id = ? AND file IS NOT NULL').all(id) as { text: string; file: string }[];
  assert.equal(waiting.length, files.length);
  for (const w of waiting) assert.equal(w.file, want[w.text as keyof typeof want], w.text);
});

test('a file that someone linked stays linked when their account is deleted', async () => {
  const id = await project();
  const other = await project({ 'a.bib': '@book{one}\n' });
  await ada.call('POST', '/api/admin/users', { username: 'cleo', name: 'Cleo', password: 'correct horse' });
  const cleo = await signedIn(srv.base, 'cleo', false);
  for (const p of [id, other]) await ada.call('POST', P(p, '/members'), { username: 'cleo', role: 'editor' });
  const own = (await cleo.call('POST', '/api/projects', { name: 'Hers' })).id;
  await cleo.call('POST', P(id, '/links'), { kind: 'project', project: other, file: 'a.bib', path: 'a.bib' });
  await cleo.call('POST', P(id, '/links'), { kind: 'project', project: own, file: 'main.tex', path: 'copy.tex' });
  const { user } = await cleo.call('GET', '/api/me');
  await ada.call('DELETE', `/api/admin/users/${user.id}`);
  let links = await ada.call('GET', P(id, '/links'));
  assert.deepEqual(
    links.map((l: any) => l.path),
    ['a.bib', 'copy.tex'],
  );
  await ada.call('PUT', P(other, '/upload?path=a.bib'), '@book{two}\n', true);
  links = await ada.call('POST', P(id, `/links/${links[0].id}/refresh`));
  assert.equal(disk(srv.dataDir, id).read('a.bib'), '@book{two}\n');
  // What came from a project that is gone can be made a normal file.
  await assert.rejects(ada.call('PUT', P(id, '/upload?path=copy.tex'), 'mine', true), /409/);
  await ada.call('DELETE', P(id, `/links/${links[1].id}`));
  await ada.call('PUT', P(id, '/upload?path=copy.tex'), 'mine', true);
});
