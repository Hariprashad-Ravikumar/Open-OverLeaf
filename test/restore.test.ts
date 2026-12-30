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
