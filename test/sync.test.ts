import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { startServer, signedIn, tempDir, waitFor, type Client } from './helpers.js';

// Two co-authors, each with their own Open-OverLeaf on their own machine, share one git remote.
// The remote here is a bare repository on disk; GitHub behaves the same way over HTTPS.
let A: Awaited<ReturnType<typeof startServer>>;
let B: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let bob: Client;
let remote: string;
let aId: string;
let bId: string;
const providers: WebsocketProvider[] = [];

const gitOut = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

before(async () => {
  remote = path.join(await tempDir('ool-remote-'), 'paper.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  A = await startServer({ localGit: true });
  B = await startServer({ localGit: true });
  ada = await signedIn(A.base, 'ada');
  bob = await signedIn(B.base, 'bob');
  await ada.call('PATCH', '/api/me', { name: 'Ada Lovelace', email: 'ada@example.com' });
  await bob.call('PATCH', '/api/me', { name: 'Bob Dylan', email: 'bob@example.com' });
});

after(async () => {
  for (const p of providers) {
    p.destroy();
    p.awareness.destroy();
  }
  await A.stop();
  await B.stop();
});

async function write(c: Client, id: string, file: string, text: string) {
  await c.call('PUT', `/api/projects/${id}/upload?path=${encodeURIComponent(file)}`, Buffer.from(text), true);
}
async function readFile(c: Client, id: string, file: string) {
  return (await c.fetchRaw(`/api/projects/${id}/raw?path=${encodeURIComponent(file)}`)).text();
}

test('Ada links her project to an empty repository and pushes it', async () => {
  ({ id: aId } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'thesis' }));
  const st = await ada.call('POST', `/api/projects/${aId}/sync/link`, { remote, branch: 'main' });
  assert.equal(st.linked, true);
  assert.equal(st.remoteExists, false);
  const r = await ada.call('POST', `/api/projects/${aId}/sync`, { message: 'First version' });
  assert.equal(r.pushed, true);
  assert.equal(gitOut(remote, 'log', '-1', '--format=%an <%ae>', 'main'), 'Ada Lovelace <ada@example.com>');
  // History snapshots stay local.
  assert.equal(gitOut(remote, 'for-each-ref', '--format=%(refname)'), 'refs/heads/main');
});

test('Bob imports the repository into his own Open-OverLeaf', async () => {
  ({ id: bId } = await bob.call('POST', '/api/projects/import-git', { url: remote }));
  const p = await bob.call('GET', `/api/projects/${bId}`);
  assert.equal(p.mainFile, 'main.tex');
  assert.equal(p.branch, 'main');
  assert.ok(p.tree.some((e: any) => e.path === 'chapters/introduction.tex'));
  const st = await bob.call('GET', `/api/projects/${bId}/sync`);
  assert.deepEqual([st.ahead, st.behind, st.changes.length], [0, 0, 0]);
});

test('edits to different files merge cleanly in both directions', async () => {
  await write(bob, bId, 'chapters/background.tex', (await readFile(bob, bId, 'chapters/background.tex')) + '\nBob wrote this paragraph.\n');
  const rb = await bob.call('POST', `/api/projects/${bId}/sync`, { message: 'Background paragraph' });
  assert.equal(rb.pushed, true);

  await write(ada, aId, 'chapters/introduction.tex', (await readFile(ada, aId, 'chapters/introduction.tex')) + '\nAda wrote this paragraph.\n');
  const before = await ada.call('GET', `/api/projects/${aId}/sync?fetch=1`);
  assert.equal(before.behind, 1);
  assert.equal(before.changes.length, 1);
  const ra = await ada.call('POST', `/api/projects/${aId}/sync`, { message: 'Intro paragraph' });
  assert.equal(ra.state, 'ok');
  assert.equal(ra.pulled, 1);
  assert.equal(ra.pushed, true);
  assert.match(await readFile(ada, aId, 'chapters/background.tex'), /Bob wrote this paragraph/);

  const pb = await bob.call('POST', `/api/projects/${bId}/sync`, { message: '', push: false });
  assert.ok(pb.pulled >= 1);
  assert.match(await readFile(bob, bId, 'chapters/introduction.tex'), /Ada wrote this paragraph/);
  const authors = gitOut(remote, 'log', '--format=%an', 'main').split('\n');
  assert.ok(authors.includes('Bob Dylan') && authors.includes('Ada Lovelace'));
});

test('a pull reaches an open editor without losing what the person is typing', async () => {
  const { docId } = await ada.call('GET', `/api/projects/${aId}/doc?path=main.tex`);
  const cookie = ada.cookie;
  class CookieWS extends WebSocket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols, { headers: { cookie } });
    }
  }
  const doc = new Y.Doc();
  const p = new WebsocketProvider(A.base.replace('http', 'ws') + '/ws/doc', `${aId}/${docId}`, doc, { WebSocketPolyfill: CookieWS as any, disableBc: true });
  providers.push(p);
  await new Promise<void>((r) => p.once('sync', () => r()));
  const text = doc.getText('content');

  // Bob changes the title line and pushes.
  const mainB = await readFile(bob, bId, 'main.tex');
  await write(bob, bId, 'main.tex', mainB.replace('\\tableofcontents', '\\tableofcontents\n\\listoffigures'));
  await bob.call('POST', `/api/projects/${bId}/sync`, { message: 'List of figures' });

  // Ada is typing at the end of the document while she pulls.
  text.insert(text.toString().indexOf('\\end{document}'), '% Ada typing\n');
  const r = await ada.call('POST', `/api/projects/${aId}/sync`, { message: 'Note' });
  assert.equal(r.state, 'ok');
  await waitFor(() => text.toString().includes('\\listoffigures') && text.toString().includes('% Ada typing'));
  await waitFor(async () => (await readFile(ada, aId, 'main.tex')).includes('\\listoffigures'));
});

test('overlapping edits stop with a conflict that can be resolved in the editor', async () => {
  await bob.call('POST', `/api/projects/${bId}/sync`, { message: '', push: false });
  const intro = await readFile(bob, bId, 'chapters/introduction.tex');
  await write(bob, bId, 'chapters/introduction.tex', intro.replace('\\chapter{Introduction}', '\\chapter{Introduction and motivation}'));
  await bob.call('POST', `/api/projects/${bId}/sync`, { message: 'Bob renames chapter' });

  const introA = await readFile(ada, aId, 'chapters/introduction.tex');
  await write(ada, aId, 'chapters/introduction.tex', introA.replace('\\chapter{Introduction}', '\\chapter{Overview}'));
  const r = await ada.call('POST', `/api/projects/${aId}/sync`, { message: 'Ada renames chapter' });
  assert.equal(r.state, 'conflict');
  assert.deepEqual(r.conflicts, ['chapters/introduction.tex']);
  const st = await ada.call('GET', `/api/projects/${aId}/sync`);
  assert.equal(st.merging, true);
  const marked = await readFile(ada, aId, 'chapters/introduction.tex');
  assert.match(marked, /<<<<<<< /);

  // A sync is refused while the merge is open, and "edited" is refused while markers remain.
  await assert.rejects(ada.call('POST', `/api/projects/${aId}/sync`, { message: 'x' }), (e: any) => e.status === 409);
  await assert.rejects(
    ada.call('POST', `/api/projects/${aId}/sync/resolve`, { path: 'chapters/introduction.tex', choice: 'edited' }),
    (e: any) => e.status === 400,
  );

  // Ada fixes the file by hand, keeping both ideas.
  const fixed = marked.replace(/<<<<<<< [^\n]*\n[\s\S]*?>>>>>>> [^\n]*\n/, '\\chapter{Overview and motivation}\n');
  await write(ada, aId, 'chapters/introduction.tex', fixed);
  const after = await ada.call('POST', `/api/projects/${aId}/sync/resolve`, { path: 'chapters/introduction.tex', choice: 'edited' });
  assert.deepEqual(after.conflicts, []);
  const fin = await ada.call('POST', `/api/projects/${aId}/sync/finish`);
  assert.equal(fin.pushed, true);

  await bob.call('POST', `/api/projects/${bId}/sync`, { message: '', push: false });
  assert.match(await readFile(bob, bId, 'chapters/introduction.tex'), /\\chapter\{Overview and motivation\}/);
});

test('keep theirs and cancel also work', async () => {
  await write(bob, bId, 'main.tex', (await readFile(bob, bId, 'main.tex')).replace('12pt', '11pt'));
  await bob.call('POST', `/api/projects/${bId}/sync`, { message: 'Smaller font' });
  await write(ada, aId, 'main.tex', (await readFile(ada, aId, 'main.tex')).replace('12pt', '10pt'));
  let r = await ada.call('POST', `/api/projects/${aId}/sync`, { message: 'Tiny font' });
  assert.equal(r.state, 'conflict');
  await ada.call('POST', `/api/projects/${aId}/sync/abort`);
  const st = await ada.call('GET', `/api/projects/${aId}/sync`);
  assert.equal(st.merging, false);
  assert.match(await readFile(ada, aId, 'main.tex'), /10pt/);

  r = await ada.call('POST', `/api/projects/${aId}/sync`, { message: 'Try again' });
  assert.equal(r.state, 'conflict');
  await ada.call('POST', `/api/projects/${aId}/sync/resolve`, { path: 'main.tex', choice: 'theirs' });
  const fin = await ada.call('POST', `/api/projects/${aId}/sync/finish`);
  assert.equal(fin.pushed, true);
  assert.match(await readFile(ada, aId, 'main.tex'), /11pt/);
});

test('the result still compiles after all that merging', async () => {
  const r = await ada.call('POST', `/api/projects/${aId}/compile`, {});
  assert.equal(r.pdf, true);
  assert.ok(!r.entries.some((e: any) => e.severity === 'error'), JSON.stringify(r.entries.filter((e: any) => e.severity === 'error')));
});

test('a wrong remote gives a readable error', async () => {
  const { id } = await ada.call('POST', '/api/projects', { name: 'Lost', template: 'blank' });
  await ada.call('POST', `/api/projects/${id}/sync/link`, { remote: '/nonexistent/repo.git' });
  await assert.rejects(ada.call('POST', `/api/projects/${id}/sync`, { message: 'x' }), (e: any) => e.status === 502 && typeof e.data.error === 'string');
  await assert.rejects(ada.call('POST', `/api/projects/${id}/sync/link`, { remote: 'https://user:secret@github.com/a/b.git' }), (e: any) => e.status >= 400);
});

test('a paper in a subfolder of a repository compiles after an import, and after a co-author pushes to it', async () => {
  const bare = path.join(await tempDir('ool-remote-'), 'study.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const work = await tempDir('ool-work-');
  execFileSync('git', ['clone', '-q', bare, work], { stdio: 'ignore' });
  const put = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(work, rel)), { recursive: true });
    fs.writeFileSync(path.join(work, rel), text);
  };
  const push = (message: string) => {
    gitOut(work, 'add', '-A');
    gitOut(work, '-c', 'user.name=Cy', '-c', 'user.email=cy@example.com', 'commit', '-qm', message);
    gitOut(work, 'push', '-q', 'origin', 'HEAD:main');
  };
  put('README.md', '# Study\n');
  put('code/run.py', 'print(1)\n');
  put('paper/refs.bib', '@book{knuth, author={Knuth, Donald}, title={The TeXbook}, year={1984}, publisher={Addison}}\n');
  put('paper/sections/intro.tex', '\\section{Intro}\nAs in \\cite{knuth}.\n');
  put(
    'paper/main.tex',
    '\\documentclass{article}\n\\begin{document}\n\\input{sections/intro}\n\\bibliographystyle{plain}\\bibliography{refs}\n\\end{document}\n',
  );
  push('Paper');

  const { id } = await bob.call('POST', '/api/projects/import-git', { url: bare });
  assert.equal((await bob.call('GET', `/api/projects/${id}`)).mainFile, 'paper/main.tex');
  const clean = async () => {
    const r = await bob.call('POST', `/api/projects/${id}/compile`, {});
    assert.equal(r.status, 'success', JSON.stringify(r.entries));
    assert.ok(!r.entries.some((e: any) => /undefined/i.test(e.message)), JSON.stringify(r.entries));
  };
  await clean();

  put('paper/sections/method.tex', '\\section{Method}\nCy wrote this.\n');
  put('paper/sections/intro.tex', '\\section{Intro}\nAs in \\cite{knuth}.\n\\input{sections/method}\n');
  push('Method');
  await write(bob, id, 'paper/refs.bib', (await readFile(bob, id, 'paper/refs.bib')) + '% checked by Bob\n');
  const r = await bob.call('POST', `/api/projects/${id}/sync`, { message: 'Check the references' });
  assert.deepEqual([r.state, r.pulled, r.pushed], ['ok', 1, true]);
  await clean();
  gitOut(work, 'pull', '-q', 'origin', 'main');
  assert.match(fs.readFileSync(path.join(work, 'paper/refs.bib'), 'utf8'), /checked by Bob/);
  // Nothing from the compile ends up in the repository.
  assert.deepEqual(gitOut(work, 'ls-files').split('\n').sort(), [
    'README.md',
    'code/run.py',
    'paper/main.tex',
    'paper/refs.bib',
    'paper/sections/intro.tex',
    'paper/sections/method.tex',
  ]);
});

test('a paper with Windows line ends that both sides edited merges without a conflict', async () => {
  const bare = path.join(await tempDir('ool-remote-'), 'win.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const work = await tempDir('ool-work-');
  execFileSync('git', ['clone', '-q', bare, work], { stdio: 'ignore' });
  const body = [
    '\\documentclass{article}',
    '\\begin{document}',
    ...Array.from({ length: 60 }, (_, i) => `Paragraph ${i} of the paper.\r\n`),
    '\\end{document}',
    '',
  ].join('\r\n');
  const push = (text: string) => {
    fs.writeFileSync(path.join(work, 'main.tex'), text);
    gitOut(work, 'add', '-A');
    gitOut(work, '-c', 'user.name=Cy', '-c', 'user.email=cy@example.com', 'commit', '-qm', 'Cy');
    gitOut(work, 'push', '-q', 'origin', 'HEAD:main');
  };
  gitOut(work, 'config', 'core.autocrlf', 'false');
  push(body);
  const { id } = await bob.call('POST', '/api/projects/import-git', { url: bare });
  const { docId } = await bob.call('GET', `/api/projects/${id}/doc?path=main.tex`);
  const doc = B.core.docs.get(id, docId)!;
  doc.text.insert(doc.text.toString().indexOf('Paragraph 3 '), 'New: ');
  push(body.replace('Paragraph 50 of', 'Paragraph fifty of'));
  const r = await bob.call('POST', `/api/projects/${id}/sync`, { message: 'Bob' });
  assert.deepEqual([r.state, r.conflicts], ['ok', []]);
  const want = body.replaceAll('\r\n', '\n').replace('Paragraph 3 ', 'New: Paragraph 3 ').replace('Paragraph 50 of', 'Paragraph fifty of');
  assert.equal(doc.text.toString(), want);
});
