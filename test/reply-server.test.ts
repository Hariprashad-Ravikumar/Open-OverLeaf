/** Answers to reviewers, shared by everyone on the paper. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import type { ReplyPoint } from '../shared/reply.js';
import { splitLetter } from '../shared/reply.js';
import { client, signedIn, startServer, waitFor, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let bob: Client;
let eve: Client;
let p: string;
const points = async (c = ada) => (await c.call<{ points: ReplyPoint[] }>('GET', `${p}/reply`)).points;
const LETTER = `Dear Ada,

Reviewer #1: Good paper.

1. The sign in Eq. (2) is wrong.
2. Say more about α & β, 100% of it.

Reviewer #2:
- Too long.
- Too short.`;

before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
  const join = async (username: string) => {
    await ada.call('POST', '/api/admin/users', { username, name: username, password: 'correct horse' });
    const c = client(srv.base);
    await c.call('POST', '/api/login', { username, password: 'correct horse' });
    return c;
  };
  bob = await join('bob');
  eve = await join('eve');
  p = `/api/projects/${(await ada.call('POST', '/api/projects', { name: 'Paper' })).id}`;
  const src = String.raw`\documentclass{article}
\newcommand{\bra}[1]{\langle #1 |}
\title{Engines \& more\thanks{NSF}}
\begin{document}
Old sentence about $\bra{x}$.
\end{document}
`;
  await ada.call('PUT', `${p}/upload?path=main.tex`, src, true);
  await ada.call('POST', `${p}/members`, { username: 'bob', role: 'editor' });
  await ada.call('POST', `${p}/members`, { username: 'eve', role: 'viewer' });
});
after(() => srv.stop());

test('a letter becomes points that co-authors see at once', async () => {
  const heard: string[] = [];
  const ws = new WebSocket(`${srv.base.replace('http', 'ws')}/ws/events/${p.split('/').pop()}`, { headers: { cookie: bob.cookie } });
  ws.on('message', (d) => heard.push(JSON.parse(String(d)).type));
  await new Promise((r) => ws.on('open', r));
  await ada.call('POST', `${p}/reply`, { points: splitLetter(LETTER).points });
  await waitFor(() => heard.includes('reply'));
  ws.close();
  const list = await points(bob);
  assert.deepEqual(
    list.map((x) => `${x.reviewer} ${x.label} ${x.text}`),
    [
      'Reviewer 1  Good paper.',
      'Reviewer 1 1 The sign in Eq. (2) is wrong.',
      'Reviewer 1 2 Say more about α & β, 100% of it.',
      'Reviewer 2  Too long.',
      'Reviewer 2  Too short.',
    ],
  );
});

test('two people who write at once do not lose each other: the second is told', async () => {
  const [, sign] = await points();
  await bob.call('PATCH', `${p}/reply/${sign.id}`, { version: sign.version, answer: 'Fixed.' });
  await assert.rejects(ada.call('PATCH', `${p}/reply/${sign.id}`, { version: sign.version, answer: 'No.' }), /409.*bob changed this point/);
  const now = (await points())[1];
  assert.deepEqual([now.answer, now.by], ['Fixed.', 'bob']);
  await ada.call('PATCH', `${p}/reply/${sign.id}`, { version: now.version, state: 'done' });
  assert.equal((await points())[1].state, 'done');
});

test('points are split, joined and deleted, and stay in order after a restart of the page', async () => {
  let list = await points();
  await ada.call('POST', `${p}/reply/${list[2].id}/split`, { version: list[2].version, at: 'Say more about α & β,'.length });
  list = await points();
  assert.deepEqual([list[2].text, list[3].text, list.length], ['Say more about α & β,', '100% of it.', 6]);
  await ada.call('POST', `${p}/reply/${list[3].id}/merge`, { version: list[3].version });
  list = await points();
  assert.equal(list[2].text, 'Say more about α & β,\n\n100% of it.');
  await assert.rejects(ada.call('DELETE', `${p}/reply/${list[4].id}`), /409/);
  await ada.call('DELETE', `${p}/reply/${list[4].id}?version=${list[4].version}`);
  await ada.call('POST', `${p}/reply/restore`, { ids: [list[4].id] });
  assert.deepEqual(await points(), list, 'back as it was');
  await assert.rejects(ada.call('POST', `${p}/reply/restore`, { ids: [list[4].id] }), /404/);
  await ada.call('DELETE', `${p}/reply/${list[4].id}?version=${list[4].version}`);
  await ada.call('POST', `${p}/reply`, { points: [{ reviewer: 'Reviewer 1', text: 'One more.' }] });
  assert.deepEqual(
    (await points()).map((x) => x.text.split(/\s/)[0]),
    ['Good', 'The', 'Say', 'One', 'Too'],
  );
});

test('people who only read, and people outside, change nothing', async () => {
  const [first] = await points(eve);
  for (const [method, url, body] of [
    ['POST', '/reply', { points: [{ reviewer: 'x', text: 'x' }] }],
    ['PATCH', `/reply/${first.id}`, { version: first.version, answer: 'x' }],
    ['POST', `/reply/${first.id}/split`, { version: first.version, at: 3 }],
    ['POST', `/reply/${first.id}/merge`, { version: first.version }],
    ['DELETE', `/reply/${first.id}`, undefined],
    ['DELETE', '/reply', undefined],
    ['POST', '/reply/restore', { ids: [first.id] }],
    ['POST', '/reply/export', { file: 'x.tex' }],
  ] as const)
    await assert.rejects(eve.call(method, `${p}${url}`, body), /403/, `${method} ${url}`);
  const other = `/api/projects/${(await ada.call('POST', '/api/projects', { name: 'Other' })).id}`;
  await assert.rejects(eve.call('GET', `${other}/reply`), /404/);
  // A point of one project can't be reached through another.
  await assert.rejects(ada.call('PATCH', `${other}/reply/${first.id}`, { version: first.version, answer: 'x' }), /404/);
  await assert.rejects(ada.call('DELETE', `${other}/reply/${first.id}?version=${first.version}`), /404/);
  await ada.call('DELETE', `${p}/reply/${first.id}?version=${first.version}`);
  await assert.rejects(ada.call('POST', `${other}/reply/restore`, { ids: [first.id] }), /404/);
  await ada.call('POST', `${p}/reply/restore`, { ids: [first.id] });
  assert.equal((await points())[0].id, first.id);
});

test('suggestions and changes since a version can be linked, and the letter quotes them', async () => {
  const [version] = await ada.call('GET', `${p}/history`);
  await ada.call('POST', `${p}/replace`, { query: 'Old', replacement: 'A new, better', suggest: true });
  const changes = await ada.call('GET', `${p}/reply/changes`);
  assert.deepEqual(changes, [{ file: 'main.tex', line: 5, quote: 'A new, better', was: 'Old', by: 'ADA' }]);
  await waitFor(async () => (await ada.call<unknown[]>('GET', `${p}/reply/passages?from=${version.sha}`)).length > 0);
  const [passage] = await ada.call('GET', `${p}/reply/passages?from=${version.sha}`);
  assert.equal(passage.line, 5);
  assert.match(passage.quote, /^A new, better sentence/);
  await assert.rejects(ada.call('GET', `${p}/reply/passages?from=${'0'.repeat(40)}`), /no such version/);
  await assert.rejects(ada.call('GET', `${p}/reply/passages?from=--output=x`), /400/);

  const [, sign] = await points();
  await ada.call('PATCH', `${p}/reply/${sign.id}`, {
    version: sign.version,
    answer: 'You are right, $\\bra{x}$ & all of it, 100%. See \\cite{a}.',
    links: [{ kind: 'version', ...passage, since: 'First' }],
  });
  // The line moves down before the letter is written.
  const main = await (await ada.fetchRaw(`${p}/raw?path=main.tex`)).text();
  await ada.call('PUT', `${p}/upload?path=main.tex`, main.replace('\\title', '\n\n\\title'), true);

  await assert.rejects(ada.call('POST', `${p}/reply/export`, { file: 'main.tex', replace: true }), /the paper itself/);
  await assert.rejects(ada.call('POST', `${p}/reply/export`, { file: '../x.tex' }), /400/);
  const made = await ada.call('POST', `${p}/reply/export`, { file: 'response.tex' });
  assert.deepEqual(made, { path: 'response.tex', open: 4, stale: [] });
  await assert.rejects(ada.call('POST', `${p}/reply/export`, { file: 'response.tex' }), /409.*already there/);
  await ada.call('POST', `${p}/reply/export`, { file: 'response.tex', replace: true });
  const tex = await (await ada.fetchRaw(`${p}/raw?path=response.tex`)).text();
  assert.match(tex, /Engines \\& more/);
  assert.match(tex, /main\.tex, line 7/);
  assert.match(tex, /A new, better sentence about \$\\bra\{x\}\$/);

  // It compiles as it is, with nothing around it.
  await ada.call('PATCH', p, { mainFile: 'response.tex' });
  const built = await ada.call('POST', `${p}/compile`, {});
  assert.equal(built.status, 'success', JSON.stringify(built.entries));
  await ada.call('PATCH', p, { mainFile: 'main.tex' });

  const pdf = await eve.fetchRaw(`${p}/reply/letter.pdf`);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.equal(Buffer.from(await pdf.arrayBuffer()).toString('latin1', 0, 5), '%PDF-');
  assert.match(await (await eve.fetchRaw(`${p}/reply/letter.md`)).text(), /^# Response to the reviewers\n\nEngines & more\n/);

  // A passage that was rewritten since is named.
  await ada.call('PUT', `${p}/upload?path=main.tex`, main.replace(/A new, better sentence/, 'Another one'), true);
  assert.deepEqual((await ada.call('POST', `${p}/reply/export`, { file: 'response.tex', replace: true })).stale, ['Reviewer 1, point 1']);
});

test('everything can be cleared for the next round, and goes with the project', async () => {
  await ada.call('DELETE', `${p}/reply`);
  assert.deepEqual(await points(), []);
  await assert.rejects(ada.call('GET', `${p}/reply/letter.md`), /Paste the decision letter/);
});

test('a citation in an answer prints with the number it has in the compiled paper', async () => {
  const q = `/api/projects/${(await ada.call('POST', '/api/projects', { name: 'Cited' })).id}`;
  const src = String.raw`\documentclass{article}\begin{document}\cite{two}\begin{thebibliography}{9}\bibitem{one} A.\bibitem{two} B.\end{thebibliography}\end{document}`;
  await ada.call('PUT', `${q}/upload?path=main.tex`, src, true);
  await ada.call('POST', `${q}/reply`, { points: [{ reviewer: 'Reviewer 1', text: 'Why?' }] });
  const [x] = (await ada.call('GET', `${q}/reply`)).points;
  await ada.call('PATCH', `${q}/reply/${x.id}`, { version: 1, answer: 'See \\cite{two,new}.' });
  const letter = async () => (await ada.fetchRaw(`${q}/reply/letter.md`)).text();
  assert.match(await letter(), /See \[two, new\]\./, 'before the first compile the keys stand in');
  await ada.call('POST', `${q}/compile`, {});
  assert.match(await letter(), /See \[2, new\]\./);
});
