/** Remarks and changes made on the page, over the server and with real compiles. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import type { Finished, Note, NotesAnswer } from '../shared/notes.js';
import { anchorAt } from '../shared/anchor.js';
import { placeOf, sayWaiting, type WaitingItem } from '../shared/waiting.js';
import { client, signedIn, startServer, type Client } from './helpers.js';
import { dragged, wordsOf, type Word } from './paper.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let guest: Client;
let viewer: Client;
let editor: Client;
let id: string;
let page: Word[];

const status = (n: number) => (e: any) => (assert.equal(e.status, n, e.message), true);
const url = (p = '') => `/api/projects/${id}${p}`;
const put = (file: string, text: string) => ada.call('PUT', url(`/upload?path=${encodeURIComponent(file)}`), Buffer.from(text), true);
const source = async (file: string) => String(await ada.call('GET', url(`/raw?path=${encodeURIComponent(file)}`)));
const notes = async (c = ada, all = '') => (await c.call<NotesAnswer>('GET', url(`/notes${all}`))).notes;
async function compile() {
  const r = await ada.call('POST', url('/compile'), {});
  assert.equal(r.pdf, true, r.output);
  page = wordsOf(path.join(srv.dataDir, 'builds', id, 'served', 'main.pdf'));
  return r;
}
async function join(role: string, name: string) {
  const { token } = await ada.call('POST', url('/share-links'), { role, guests: true });
  const c = client(srv.base);
  await c.call('POST', `/api/join/${token}/guest`, { name });
  return c;
}
/** The words of a page that a note's boxes cover. */
const covered = (n: Note) =>
  page
    .filter((w) => n.boxes.some((b) => b.page === w.page && w.x > b.h - 1 && w.x < b.h + b.width + 1 && w.y < b.v + 1 && w.y > b.v - b.height - 2))
    .map((w) => w.text)
    .join(' ');

const main = `\\documentclass{article}
\\usepackage[T1]{fontenc}
\\title{On Waves}
\\begin{document}
\\maketitle
\\section{Introduction}\\label{intro}
The energy density of a field is what we measure. The energy density of the
vacuum is small, and the energy density of a wave is $u = \\frac{1}{2} E^2$ as in \\cite{smith}.

A second paragraph about caf\\'es and offices.
\\include{ch/two}
\\begin{thebibliography}{9}\\bibitem{smith} J. Smith. A book.\\end{thebibliography}
\\end{document}
`;
const two = `\\section{Results}
We find that the results agree with the theory, one after the other.
\\begin{itemize}
\\item The first result is good.
\\item The second result is better.
\\end{itemize}
`;

before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
  await ada.call('POST', '/api/admin/users', { username: 'eve', name: 'Eve', password: 'correct horse' });
  editor = await signedIn(srv.base, 'eve', false);
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' }));
  await ada.call('POST', url('/members'), { username: 'eve', role: 'editor' });
  await put('main.tex', main);
  await put('ch/two.tex', two);
  guest = await join('reviewer', 'Emmy');
  viewer = await join('viewer', 'Vic');
});
after(() => srv.stop());

test('without a PDF a remark still finds its place by file and line', async () => {
  const { note, exact } = await ada.call('POST', url('/notes'), { file: 'main.tex', line: 10, quote: 'cafés', body: 'Coffee?' });
  assert.deepEqual([note.file, note.line, note.quote, note.boxes, exact], ['main.tex', 10, 'cafés', [], true]);
  assert.equal((await ada.call<NotesAnswer>('GET', url('/notes'))).build, null);
  await ada.call('DELETE', url(`/comments/${note.id}`));
});

test('a guest who reviews selects words on the page, and the remark lands on them in the source', async () => {
  const { buildId } = await compile();
  const third = dragged(page, 'energy', 'density', 3);
  const { note, exact } = await guest.call<{ note: Note; exact: boolean }>('POST', url('/notes'), { ...third, body: 'Which one?' });
  assert.equal(exact, true);
  assert.deepEqual([note.kind, note.file, note.line, note.quote, note.body, note.resolved], ['comment', 'main.tex', 8, 'energy density', 'Which one?', false]);
  assert.match(note.user.name, /^Emmy \(guest\)$/);
  assert.equal(note.words, 'energy density');
  assert.match(covered(note), /small, and the energy density of a wave/);
  assert.ok(note.boxes.length <= 3);
  const list = await ada.call<NotesAnswer>('GET', url('/notes'));
  assert.equal(list.build, buildId);
  assert.deepEqual(
    list.notes.map((n) => n.id),
    [note.id],
  );
  // It is an ordinary comment for every other screen, and somebody can answer it.
  const [c] = await ada.call('GET', url('/comments'));
  assert.deepEqual([c.file, c.quote, c.body], ['main.tex', 'energy density', 'Which one?']);
  await ada.call('POST', url('/comments'), { threadId: note.id, body: 'The last.' });
  assert.deepEqual(
    (await notes(guest))[0].replies!.map((r) => [r.user.name, r.body]),
    [['ADA', 'The last.']],
  );
  // Whoever can only read may remark too, and take the remark back.
  const other = await viewer.call('POST', url('/notes'), { ...third, body: 'Mine' });
  assert.equal(other.exact, true);
  await viewer.call('DELETE', url(`/comments/${other.note.id}`));
  await assert.rejects(client(srv.base).call('GET', url('/notes')), status(401));
  await assert.rejects(guest.call('POST', url('/notes'), { ...third, body: ' ' }), status(400));
  assert.equal((await viewer.call<NotesAnswer>('GET', url('/notes'))).notes.length, 1);
});

test('words with a formula and a citation, words that nobody can find, and a remark on the whole paper', async () => {
  const formula = await guest.call('POST', url('/notes'), { ...dragged(page, 'wave', '[1].'), body: 'Units?' });
  assert.equal(formula.exact, true);
  const anchor = await paragraph(guest, { ...dragged(page, 'wave', '[1].') });
  assert.match(anchor.text, /^The energy density of a field[^]*\\cite\{smith\}\.$/);
  const at = dragged(page, 'theory,');
  const lost = await guest.call('POST', url('/notes'), { ...at, quote: '\uf0b7\uf0b7 completely different words here', body: 'Hm' });
  assert.deepEqual([lost.exact, lost.note.file, lost.note.line], [false, 'ch/two.tex', 2]);
  // It keeps the words that were chosen, says that they aren't there, and marks no others.
  assert.deepEqual([lost.note.near, lost.note.words, lost.note.quote], [true, '', '\uf0b7\uf0b7 completely different words here']);
  const whole = await guest.call('POST', url('/notes'), { body: 'A fine paper.' });
  assert.deepEqual([whole.note.file, whole.note.line, whole.note.boxes, whole.note.words], [null, null, [], '']);
  assert.equal((await notes())[0].id, whole.note.id, 'remarks on the whole paper come first');
  assert.deepEqual(
    (await notes()).slice(1).map((n) => n.file),
    ['main.tex', 'main.tex', 'ch/two.tex'],
  );
  // Everything that shows comments still works, and answering such a remark too.
  const row = (await ada.call('GET', url('/comments'))).find((c: any) => c.id === whole.note.id);
  assert.equal(row.file, '');
  await ada.call('POST', url('/comments'), { threadId: whole.note.id, body: 'Thank you!' });
  const [news] = (await guest.call<{ items: WaitingItem[] }>('GET', '/api/waiting')).items;
  assert.equal(news.file, null);
  assert.equal(sayWaiting(news), 'replied to your comment');
  assert.equal(placeOf(news), `/project/${id}?thread=${whole.note.id}`);
  for (const n of [formula, lost, whole]) await ada.call('POST', url(`/comments/${n.note.id}/resolve`), { resolved: true });
  assert.equal((await notes()).length, 1);
  assert.equal((await notes(ada, '?all=1')).length, 4);
});

const paragraph = (c: Client, q: Record<string, unknown>) =>
  c.call('GET', url(`/paragraph?${new URLSearchParams(Object.entries(q).map(([k, v]) => [k, String(v)]))}`));

test('a reviewer rewrites a paragraph from the page, and it waits as small suggestions', async () => {
  const p = await paragraph(viewer, dragged(page, 'agree'));
  assert.deepEqual([p.file, p.line, p.text], ['ch/two.tex', 2, 'We find that the results agree with the theory, one after the other.']);
  assert.equal((await paragraph(guest, { file: 'ch/two.tex', line: 5 })).text, '\\item The second result is better.');
  assert.equal((await paragraph(guest, dragged(page, 'Results'))).text, '\\section{Results}');
  assert.equal((await paragraph(guest, dragged(page, 'Waves'))).text, '\\title{On Waves}');
  const text = p.text.replace('agree with', 'confirm').replace('one after the other', 'one by one');
  const sent = { file: p.file, from: p.from, to: p.to, old: p.text, text };
  await assert.rejects(viewer.call('POST', url('/paragraph'), sent), status(403));
  const r = await guest.call('POST', url('/paragraph'), sent);
  assert.deepEqual([r.suggested, r.text, r.from], [true, text, p.from]);
  const list = (await notes()).filter((n) => n.kind === 'suggestion');
  assert.deepEqual(
    list.map((n) => [n.deleted, n.inserted, n.file, n.line, n.user.name]),
    [
      ['agree with', 'confirm', 'ch/two.tex', 2, 'Emmy (guest)'],
      ['after the other', 'by one', 'ch/two.tex', 2, 'Emmy (guest)'],
    ],
  );
  assert.deepEqual(
    list.map((n) => n.words),
    ['confirm', 'by one'],
  );
  assert.equal(list[0].id, list[0].ids!.join());
  // The place is known although the PDF still has the old words.
  assert.match(covered(list[0]), /results agree/);
  await compile();
  assert.match(covered((await notes()).find((n) => n.inserted === 'confirm')!), /results con(fi|\x1c)rm the theory/);
  // The old text is gone now.
  await assert.rejects(guest.call('POST', url('/paragraph'), sent), (e: any) => status(409)(e) && /changed this paragraph/.test(e.data.error));
});

test('an editor changes the text itself, also when it moved, with a point in the history before it', async () => {
  const p = await paragraph(editor, { file: 'main.tex', line: 10 });
  await put('main.tex', main.replace('\\section{Introduction}', '% a new line\n\n\\section{Introduction}'));
  const text = p.text.replace('offices', 'an office');
  const r = await editor.call('POST', url('/paragraph'), { ...p, old: p.text, text });
  assert.deepEqual([r.suggested, r.line], [false, 12]);
  assert.match(await source('main.tex'), /about caf\\'es and an office\.\n/);
  assert.equal((await notes()).filter((n) => n.file === 'main.tex' && n.kind === 'suggestion').length, 0);
  assert.ok((await ada.call<{ message: string }[]>('GET', url('/history'))).some((v) => v.message === 'Before a change in main.tex'));
  const s = await editor.call('POST', url('/paragraph'), { file: r.file, from: r.from, to: r.to, old: r.text, text: `${r.text} More.`, suggest: true });
  assert.equal(s.suggested, true);
  await assert.rejects(
    editor.call('POST', url('/paragraph'), { file: '../x.tex', from: 0, to: 1, old: 'a', text: 'b' }),
    (e: any) => e.status >= 400 && e.status < 500,
  );
  await assert.rejects(editor.call('POST', url('/paragraph'), { file: 'nope.tex', from: 0, to: 1, old: 'a', text: 'b' }), status(404));
  await assert.rejects(paragraph(editor, { page: 'x', x: 1, y: 2 }), status(400));
  // The words that were picked are told apart from the rest, also when the source spells them another way.
  const picked = async (q: Record<string, unknown>) => {
    const p = await paragraph(editor, q);
    return p.words && p.text.slice(p.words.from, p.words.to);
  };
  assert.equal(await picked(dragged(page, 'wave', '[1].')), 'wave is $u = \\frac{1}{2} E^2$ as in \\cite{smith}.');
  assert.equal(await picked(dragged(page, 'better.')), 'better.');
  assert.equal(await picked({ file: 'main.tex', line: 12, quote: 'zebra crossings paint themselves blue' }), undefined);
  assert.equal(await picked({ file: 'main.tex', line: 12 }), undefined);
  await assert.rejects(paragraph(editor, {}), status(400));
});

test('a paragraph with the same words somewhere else is never taken for the one that was open', async () => {
  const twins = `\\documentclass{article}\n\\begin{document}\n\\section{A}\nWe thank the referee.\n\n\\section{B}\nWe thank the referee.\n\\end{document}\n`;
  await put('twins.tex', twins);
  const open = (line: number) => paragraph(editor, { file: 'twins.tex', line });
  const save = (p: any, text: string) => editor.call('POST', url('/paragraph'), { ...p, old: p.text, text });
  const [a, b] = [await open(4), await open(7)];
  await put('twins.tex', twins.replace('We thank', 'We warmly thank'));
  // The first one is not there any more, and the second is somebody else's.
  await assert.rejects(save(a, 'We thank reviewer 1.'), (e: any) => status(409)(e) && /changed this paragraph/.test(e.data.error));
  await assert.rejects(save({ ...a, anchor: undefined }, 'We thank reviewer 1.'), status(409));
  await assert.rejects(save({ ...a, anchor: '{"from":1}' }, 'We thank reviewer 1.'), status(409));
  // The second one moved, and is still itself.
  const saved = await save(b, 'We thank reviewer 2.');
  assert.equal(await source('twins.tex'), twins.replace('We thank', 'We warmly thank').replace('B}\nWe thank the referee', 'B}\nWe thank reviewer 2'));
  const next = await save(saved, 'We thank reviewer 3.');
  assert.equal(next.line, 7);
  await ada.call('DELETE', url('/files?path=twins.tex'));
});

test('"I have read it" reaches the owner with the number of new remarks', async () => {
  const first = await guest.call<Finished>('POST', url('/finished'), { body: 'Nearly there.' });
  assert.ok(first.remarks >= 5, String(first.remarks));
  const waiting = async () => (await ada.call<{ items: WaitingItem[] }>('GET', '/api/waiting')).items.filter((i) => i.kind === 'finished');
  const [item] = await waiting();
  assert.equal(sayWaiting(item), `has read the paper and left ${first.remarks} notes`);
  assert.equal(item.text, 'Nearly there.');
  assert.equal(placeOf(item), `/project/${id}?mode=read`);
  assert.ok(
    (await notes()).some((n) => n.file === null && n.body === 'Nearly there.'),
    'what they say can be answered',
  );
  await compile();
  assert.ok((await notes(guest)).every((n) => n.since === false));
  assert.ok((await notes(ada)).every((n) => n.since === undefined));
  const { note } = await ada.call('POST', url('/notes'), { ...dragged(page, 'better'), body: 'Than what?' });
  assert.deepEqual(
    (await notes(guest)).filter((n) => n.since).map((n) => n.id),
    [note.id],
  );
  const again = await guest.call<Finished>('POST', url('/finished'), {});
  assert.equal(again.remarks, first.remarks, 'nobody looked yet, so the number stays');
  await viewer.call('POST', url('/finished'), {});
  const list = await waiting();
  assert.deepEqual(
    list.map((i) => sayWaiting(i)),
    ['has read the paper and left no new notes', `has read the paper and left ${first.remarks} notes`],
  );
  const who = await viewer.call<Finished[]>('GET', url('/finished'));
  assert.deepEqual(
    who.map((f) => f.user.name),
    ['Vic (guest)', 'Emmy (guest)'],
  );
  await ada.call('POST', `/api/waiting/${list[0].id}/open`);
  assert.equal((await waiting()).length, 1, 'it is news, and done with once somebody looked');
});

test('finishing again adds up until the owner looks, and tells each person what is new since', async () => {
  const count = async () =>
    (await ada.call<{ items: WaitingItem[] }>('GET', '/api/waiting')).items.find((i) => i.kind === 'finished' && /Emmy/.test(i.who.name));
  const mine = async (c: Client) => (await c.call<Finished[]>('GET', url('/finished'))).find((f) => f.since);
  const before = (await count())!;
  const { note } = await guest.call('POST', url('/notes'), { ...dragged(page, 'better'), body: 'One more.' });
  const own = (await notes(guest)).find((n) => n.id === note.id)!;
  assert.equal(own.since, false, 'your own words are no news to you');
  assert.deepEqual((await mine(guest))!.since, { own: 1, others: 0 });
  await ada.call('POST', url('/comments'), { threadId: note.id, body: 'Thanks.' });
  assert.equal((await notes(guest)).find((n) => n.id === note.id)!.since, true, 'an answer is');
  assert.deepEqual((await mine(guest))!.since, { own: 1, others: 1 });
  assert.equal(await mine(ada), undefined, 'who never finished has no such line');
  assert.equal((await guest.call<Finished>('POST', url('/finished'), {})).remarks, before.count + 1);
  assert.equal((await count())!.count, before.count + 1);
  assert.deepEqual((await mine(guest))!.since, { own: 0, others: 0 });
  await ada.call('POST', `/api/waiting/${(await count())!.id}/open`);
  assert.equal((await guest.call<Finished>('POST', url('/finished'), {})).remarks, 0, 'the owner knows about the rest');
});

test('a note says when its words are no longer there', async () => {
  const { id: other } = await ada.call('POST', '/api/projects', { name: 'Tea', template: 'blank' });
  const at = (p: string) => `/api/projects/${other}${p}`;
  const write = (text: string) =>
    ada.call('PUT', at('/upload?path=main.tex'), Buffer.from(`\\documentclass{article}\n\\begin{document}\n${text}\n\\end{document}\n`), true);
  const text = 'We take $k = 0.03$ in a room at 20~degrees. See Figure~\\ref{no}.\n\nThe tea is good.';
  await write(text);
  await ada.call('POST', at('/compile'), {});
  const words = wordsOf(path.join(srv.dataDir, 'builds', other, 'served', 'main.pdf'));
  const add = async (from: string, to = from) => (await ada.call('POST', at('/notes'), { ...dragged(words, from, to), body: 'x' })).note as Note;
  const list = [await add('k', '0.03'), await add('room', 'degrees.'), await add('degrees.', '??.'), await add('good.')];
  const { id: typed } = await ada.call('POST', at('/comments'), { ...(await place('The tea')), file: 'main.tex', quote: 'The tea', body: 'from Write' });
  async function place(part: string) {
    const doc = srv.core.docs.open(other, 'main.tex');
    const from = doc.text.toString().indexOf(part);
    return { anchor: anchorAt(doc.ydoc, from, from + part.length) };
  }
  const moved = async () => {
    const now = (await ada.call<NotesAnswer>('GET', at('/notes'))).notes;
    return [...list.map((n) => n.id), typed].map((i) => !!now.find((n) => n.id === i)!.moved);
  };
  assert.deepEqual(await moved(), [false, false, false, false, false], 'a formula and a number that TeX made are no change');
  await write(text.replace('room at', '\\emph{room} at').replace('20~', '20\n'));
  assert.deepEqual(await moved(), [false, false, false, false, false], 'neither is what does not show in the words');
  await write(text.replace(/We take.*20~degrees/, 'We take a warm room').replace('The tea', 'Coffee'));
  assert.deepEqual(await moved(), [true, true, true, false, true]);
  const first = (await ada.call<NotesAnswer>('GET', at('/notes'))).notes.find((n) => n.id === list[1].id)!;
  assert.equal(first.quote, list[1].quote, 'the words of then are still there to read');
});

test('a place on a figure takes a comment without words', async () => {
  const { id: other } = await ada.call('POST', '/api/projects', { name: 'Tea', template: 'example' });
  const at = (p: string) => `/api/projects/${other}${p}`;
  await ada.call('POST', at('/compile'), {});
  const words = wordsOf(path.join(srv.dataDir, 'builds', other, 'served', 'main.pdf'));
  const source = String(await ada.call('GET', at('/raw?path=main.tex')));
  // The middle of the curve, between a number on the axis and the words in the picture.
  const [a, b] = [words.find((w) => w.text === 'minutes' && w.page === 2)!, words.find((w) => w.text === 'Celsius' && w.page === 2)!];
  const { note, exact } = await ada.call('POST', at('/notes'), { page: 2, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, body: 'The axis has no label.' });
  assert.equal(exact, false);
  const lines = source.split('\n');
  assert.ok(
    note.line > lines.findIndex((l) => l.includes('\\begin{figure}')) && note.line <= lines.findIndex((l) => l.includes('\\end{figure}')) + 1,
    String(note.line),
  );
  assert.equal(note.boxes[0].page, 2);

  // A figure stands between these two paragraphs in the source, so the comment can hold on to one of them only.
  const from = words.findIndex((w, i) => w.text === 'Table' && words[i + 2].text === 'gives');
  const pick = (n: number) => ({
    ...words[from],
    quote: words
      .slice(from, from + n)
      .map((w) => w.text)
      .join(' '),
    body: 'Two things',
  });
  const two = await ada.call('POST', at('/notes'), pick(16));
  assert.deepEqual([two.exact, two.part, two.note.words], [false, true, 'Table 1 gives the same in numbers']);
  const one = await ada.call('POST', at('/notes'), pick(7));
  assert.deepEqual([one.exact, one.part], [true, undefined]);
});

test('the contents come with the numbers and pages of the last compile', async () => {
  const list = await viewer.call<any[]>('GET', url('/outline'));
  assert.deepEqual(
    list.map((o) => [o.kind, o.number, o.title, o.file, o.page]),
    [
      ['section', '1', 'Introduction', 'main.tex', 1],
      ['section', '2', 'Results', 'ch/two.tex', 2],
    ],
  );
});

test('a file that is deleted or renamed takes no other remark with it', async () => {
  const before = await notes(ada, '?all=1');
  await ada.call('POST', url('/rename'), { from: 'ch/two.tex', to: 'ch/three.tex' });
  await put('main.tex', (await source('main.tex')).replace('ch/two', 'ch/three'));
  const moved = await notes(ada, '?all=1');
  assert.equal(moved.length, before.length);
  assert.ok(moved.some((n) => n.file === 'ch/three.tex' && n.line === 2));
  await ada.call('DELETE', url('/files?path=ch/three.tex'));
  const left = await notes(ada, '?all=1');
  assert.ok(left.some((n) => n.file === 'ch/three.tex' && n.line === null && n.boxes.length === 0));
});

test('a paper in a folder, and a compile that makes no pages, leave the places where they were', async () => {
  const { id: other } = await ada.call('POST', '/api/projects', { name: 'Folder', template: 'blank' });
  const at = (p: string) => `/api/projects/${other}${p}`;
  const save = (file: string, text: string) => ada.call('PUT', at(`/upload?path=${encodeURIComponent(file)}`), Buffer.from(text), true);
  const text = '\\documentclass{report}\n\\begin{document}\n\\include{chapters/one}\n\\end{document}\n';
  await save('paper/main.tex', text);
  await save('paper/chapters/one.tex', '\\chapter{One}\nSome words that somebody selects.\n');
  await ada.call('PATCH', at(''), { mainFile: 'paper/main.tex' });
  assert.equal((await ada.call('POST', at('/compile'), {})).pdf, true);
  const words = wordsOf(path.join(srv.dataDir, 'builds', other, 'served', 'main.pdf'));
  const { note, exact } = await ada.call('POST', at('/notes'), { ...dragged(words, 'somebody'), body: 'Who?' });
  assert.deepEqual([exact, note.file, note.line, note.boxes.length], [true, 'paper/chapters/one.tex', 2, 1]);
  assert.deepEqual(
    (await ada.call<any[]>('GET', at('/outline'))).map((o) => [o.number, o.title, o.page]),
    [['1', 'One', 1]],
  );
  await save('paper/main.tex', '\\documentclass{nothing}\n');
  const broken = await ada.call('POST', at('/compile'), { stopOnError: true });
  assert.deepEqual([broken.status === 'success', broken.pdf], [false, true]);
  const now = await ada.call<NotesAnswer>('GET', at('/notes'));
  assert.deepEqual([now.build, now.notes[0].boxes], [broken.buildId, note.boxes]);
});

test('what a guest types into a suggestion is words, unless they say it is LaTeX', async () => {
  await put('signs.tex', 'It was 0.03 in all cases. The next sentence.\n\nIt was \\emph{here} once.\n');
  const open = (line: number) => paragraph(guest, { file: 'signs.tex', line });
  const change = async (c: Client, line: number, was: string, is: string, more = {}) => {
    const p = await open(line);
    return c.call('POST', url('/paragraph'), { ...p, old: p.text, text: p.text.replace(was, is), ...more });
  };
  assert.equal((await change(guest, 1, '0.03', '5% of R&D')).text, 'It was 5\\% of R\\&D in all cases. The next sentence.');
  assert.match(await source('signs.tex'), /5\\% of R\\&D in all cases/);
  assert.equal((await change(guest, 1, 'next', '$n$', { latex: true })).text, 'It was 5\\% of R\\&D in all cases. The $n$ sentence.');
  await assert.rejects(change(guest, 3, 'here}', 'here'), (e: any) => status(400)(e) && /Put it back/.test(e.data.error));
  // Programs that write for an account send LaTeX, and the box in Read says what it sends.
  assert.equal((await change(editor, 3, 'once', '\\textbf{once}', { suggest: true })).text, 'It was \\emph{here} \\textbf{once}.');
  assert.equal((await change(editor, 3, 'It was', '#1 was', { suggest: true, latex: false })).text, '\\#1 was \\emph{here} \\textbf{once}.');
  await ada.call('DELETE', url('/files?path=signs.tex'));
});

test('pages that are older than the text say so, and the text that someone read can be compared', async () => {
  const { id: other } = await ada.call('POST', '/api/projects', { name: 'Old pages', template: 'blank' });
  const at = (p: string) => `/api/projects/${other}${p}`;
  const save = (file: string, text: string) => ada.call('PUT', at(`/upload?path=${encodeURIComponent(file)}`), Buffer.from(text), true);
  const old = async () => (await ada.call('GET', at('/pages'))).old;
  assert.deepEqual(await ada.call('GET', at('/pages')), { at: null, old: false });
  await save('main.tex', '\\documentclass{report}\r\n\\begin{document}\r\n\\include{one}\r\n\\end{document}\r\n');
  await save('one.tex', '\\chapter{One}\nIt was 0.03 then.\n');
  await save('spare.tex', 'Nobody reads this.\n');
  const began = Date.now();
  await ada.call('POST', at('/compile'), {});
  const age = await ada.call('GET', at('/pages'));
  assert.deepEqual([age.old, age.at >= began - 5 && age.at <= Date.now()], [false, true]);
  await save('spare.tex', 'Nobody reads this either.\n');
  assert.equal(await old(), false, 'a file that TeX did not read');

  // Someone reads it, and it changes afterwards.
  assert.equal(await ada.call('GET', at('/since')), null, 'nobody has read it');
  await ada.call('POST', at('/finished'), { body: 'See you on Tuesday.' });
  assert.equal(await ada.call('GET', at('/since')), null, 'nothing has changed');
  assert.equal((await ada.call('GET', at('/outcome'))).comments.total, 0, 'a closing word waits for nobody');
  await save('one.tex', '\\chapter{One}\nIt was 0.05 then.\n');
  assert.equal(await old(), true);
  const since = await ada.call('GET', at('/since'));
  assert.deepEqual(await ada.call('GET', at(`/history/changed?from=${since.version}`)), [{ status: 'M', path: 'one.tex' }]);

  // One chapter alone is a preview for one person, and the pages of the paper stay as they were.
  await ada.call('POST', at('/compile'), { only: 'one.tex' });
  assert.equal(await old(), true);
  await ada.call('POST', at('/compile'), {});
  assert.equal(await old(), false);

  // Words that somebody decided about are found where they stand now.
  const box = await ada.call('GET', at('/place?file=one.tex&quote=0.05%20then'));
  assert.equal(box.page, 1);
  assert.equal(await ada.call('GET', at('/place?file=one.tex&quote=0.03%20then')), null);
  await assert.rejects(ada.call('GET', at('/place?file=one.tex')), status(400));
});
