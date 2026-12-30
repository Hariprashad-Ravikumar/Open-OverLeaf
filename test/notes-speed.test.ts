/** Two thousand notes in one long file. The limits are wide, since test machines are slow; without the indexes in shared/pagetext.ts each took ten times as long. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { anchorAt, anchorsIn } from '../shared/anchor.js';
import type { NotesAnswer } from '../shared/notes.js';
import { flowOf, indexOf, Lines, locate, unitsIn } from '../shared/pagetext.js';
import { signedIn, startServer, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let id: string;
const WORDS = 'energy density field vacuum lattice quark gluon momentum operator matrix element correlation function spacetime'.split(' ');
const line = (i: number) => Array.from({ length: 9 }, (_, k) => WORDS[(i * 5 + k * k) % WORDS.length]).join(' ');
const text = `\\documentclass{article}\n\\begin{document}\n${Array.from({ length: 8000 }, (_, i) => `${line(i)} ${i}${i % 9 ? '' : '\n'}`).join('\n')}\n\\end{document}\n`;

before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base);
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Long', template: 'blank' }));
  await ada.call('PUT', `/api/projects/${id}/upload?path=main.tex`, Buffer.from(text), true);
});
after(() => srv.stop());

/** Runs something and answers how long, at most, nobody else got an answer. */
async function longest(fn: () => Promise<unknown>) {
  let [worst, last] = [0, performance.now()];
  const timer = setInterval(() => {
    worst = Math.max(worst, performance.now() - last);
    last = performance.now();
  }, 5);
  await fn();
  await new Promise((r) => setTimeout(r, 20));
  clearInterval(timer);
  return worst;
}

test('2000 comments in one file hold up nobody', async () => {
  const doc = srv.core.docs.open(id, 'main.tex').ydoc;
  const user = (srv.db.prepare('SELECT id FROM users').get() as { id: string }).id;
  const add = srv.db.prepare(
    "INSERT INTO comments (id, project_id, thread_id, file, anchor, quote, user_id, body, created_at) VALUES (?, ?, ?, 'main.tex', ?, ?, ?, 'x', 1)",
  );
  const at = (i: number) => 100 + Math.floor((i * (text.length - 300)) / 2000);
  srv.db.exec('BEGIN');
  for (let i = 0; i < 2000; i++) add.run(`n${i}`, id, `n${i}`, anchorAt(doc, at(i), at(i) + 40), text.slice(at(i), at(i) + 40), user);
  srv.db.exec('COMMIT');
  let answer!: NotesAnswer;
  const block = await longest(async () => (answer = await ada.call('GET', `/api/projects/${id}/notes`)));
  assert.equal(answer.notes.length, 2000);
  const n = answer.notes.find((x) => x.id === 'n700')!;
  assert.equal(n.line, text.slice(0, at(700)).split('\n').length);
  assert.ok(block < 1000, `${block} ms`);
});

test('words that stand nowhere in the paper hold up nobody', async () => {
  const quote = Array.from({ length: 14 }, (_, i) => `zebra${WORDS[i].slice(2)}`).join(' ');
  const block = await longest(async () => {
    const { note } = await ada.call('POST', `/api/projects/${id}/notes`, { page: 1, x: 1, y: 1, quote, body: 'Where?' });
    assert.equal(note.file, null);
  });
  assert.ok(block < 1000, `${block} ms`);
});

test('words with mistakes are still found in a long text, and stretches of source come out as before', () => {
  const flow = flowOf(text, { macros: {} });
  const want = text.split('\n')[4000];
  const hit = locate(indexOf(flow), { quote: want.replace('quark', 'qu4rk').replace('field', 'fie1d') });
  assert.ok(hit && text.slice(hit.from, hit.to).includes(want.split(' ').at(-1)!), JSON.stringify(hit));
  const lines = new Lines('a\n\nb');
  assert.deepEqual(
    [0, 1, 2, 3, 4].map((p) => lines.at(p)),
    [1, 1, 2, 3, 3],
  );
  assert.deepEqual([lines.start(3), lines.end(3), lines.end(1), lines.start(9)], [3, 4, 1, 4]);
  // A macro makes several letters from one place, and a footnote stands behind the text around it.
  const src = 'One \\two{} three\\footnote{Four five.} six.\n';
  const small = flowOf(src, { macros: { two: { args: 0, first: null, body: 'word pair' } } });
  const read = (part: string) => small.text.slice(...unitsIn(small, src.indexOf(part), src.indexOf(part) + part.length)!).trim();
  assert.deepEqual(['\\two', 'three', 'Four five', 'six'].map(read), ['word pair', 'three', 'Four five', 'six']);
});

test('many anchors at once are where each of them is', async () => {
  const { note } = await ada.call('POST', `/api/projects/${id}/notes`, { file: 'main.tex', line: 9, quote: text.split('\n')[8].slice(0, 20), body: 'y' });
  const row = srv.db.prepare('SELECT anchor FROM comments WHERE id = ?').get(note.id) as { anchor: string };
  const { ydoc } = srv.core.docs.open(id, 'main.tex');
  ydoc.getText('content').insert(3, 'abc');
  const at = anchorsIn(ydoc)(row.anchor)!;
  assert.equal(ydoc.getText('content').toString().slice(at.from, at.to), text.split('\n')[8].slice(0, 20));
  assert.equal(anchorsIn(ydoc)('nothing'), null);
});
