import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { readAnswer } from '../shared/claims/judge.js';
import { passagesOfPdf } from '../shared/claims/pdf.js';
import type { Client } from './helpers.js';

const r = String.raw;

/** A tar archive with these files. A kind of its own makes it a link or something else. */
function tar(files: [name: string, data: string | Buffer, kind?: string][]): Buffer {
  const parts: Buffer[] = [];
  for (const [name, data, kind = '0'] of files) {
    const body = Buffer.from(data as string);
    const head = Buffer.alloc(512);
    head.write(name, 0, 100);
    head.write('0000644\0', 100);
    head.write(`${body.length.toString(8).padStart(11, '0')} `, 124);
    head.write(kind, 156);
    head.write('ustar\0' + '00', 257);
    if (kind === '2') head.write('/etc/passwd', 157);
    parts.push(head, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  return Buffer.concat([...parts, Buffer.alloc(1024)]);
}
const PAPER = r`\documentclass{article}\input{macros}\begin{document}\begin{abstract}We obtain $\gA = 1.218(25)(30)$.\end{abstract}
We compute the axial charge of the nucleon on eleven ensembles with staggered quarks. The largest error comes from excited states, which we remove with a fit of three states.
\input{tab}\end{document}`;
const SENT: Record<string, Buffer | number> = {
  '1806.09006': gzipSync(
    tar([
      ['paper/', '', '5'],
      ['ms.tex', PAPER],
      ['macros.tex', r`\newcommand{\gA}{g_A}`],
      ['tab.tex', r`\begin{table}\caption{Charges.}\begin{tabular}{cc} Run & $g_A$ \\ a09 & 1.231(25) \end{tabular}\end{table}`],
      ['../../escape.tex', 'out'],
      ['link.tex', '', '2'],
      ['fig.pdf', Buffer.alloc(3000, 7)],
    ]),
  ),
  '2001.00001': gzipSync(r`\documentclass{article}\begin{document}The gap is $1.52(3)$~eV in this one file.\end{document}`),
  '2001.00002': Buffer.from('%PDF-1.5 and so on'),
  '2001.00003': gzipSync(Buffer.alloc(210_000_000)),
  '2001.00004': gzipSync('%auto-ignore\nThis paper has been withdrawn.'),
  '2001.00005': Buffer.from([0x1f, 0x8b, 8, 0, 1, 2, 3]),
  'hep-lat/0101001': gzipSync(tar([['a.tex', r`\documentstyle{article}\begin{document}Old papers have $m = 0.777(5)$ too.\end{document}`]])),
};
const asked: string[] = [];
let answers: string[] = [];
const prompts: any[] = [];
const web = http.createServer((req, res) => {
  asked.push(req.url!);
  if (req.url === '/v1/chat/completions') {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      prompts.push(JSON.parse(body));
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: answers.shift() ?? '{"answer":"not there","quote":""}' } }] }));
    });
    return;
  }
  const sent = SENT[decodeURIComponent(/^\/e-print\/(.+)$/.exec(req.url!)?.[1] ?? '')];
  if (!sent) return void ((res.statusCode = 404), res.end('No source'));
  res.end(sent);
});

const BIB = `@article{gupta, title={Axial charge}, author={Gupta, R. and Jang, Y.}, year=2018, eprint={1806.09006}, archiveprefix={arXiv}}
@article{one, title={One file}, author={One, A.}, year=2020, eprint={2001.00001}, archiveprefix={arXiv}}
@article{pdfonly, title={PDF}, author={Pdf, A.}, year=2020, eprint={2001.00002}, archiveprefix={arXiv}}
@article{bomb, title={Bomb}, author={Bomb, A.}, year=2020, eprint={2001.00003}, archiveprefix={arXiv}}
@article{gone, title={Gone}, author={Gone, A.}, year=2020, eprint={2001.00004}, archiveprefix={arXiv}}
@article{broken, title={Broken}, author={Broken, A.}, year=2020, eprint={2001.00005}, archiveprefix={arXiv}}
@article{lost, title={Lost}, author={Lost, A.}, year=2020, url={https://arxiv.org/abs/2001.09999}}
@article{old, title={Old}, author={Old, A.}, year=2001, eprint={hep-lat/0101001}}
@article{journal, title={Only in a journal}, author={Paid, A.}, year=2011, doi={10.1000/x}}`;
const MAIN = r`\documentclass{article}
\begin{document}
\begin{abstract}We find $g_A = 1.246(11)$ at a mass of $138(2)$~MeV.\end{abstract}
Our fit gives $g_A = 1.246(28)$ at 138(2)~MeV.
Earlier work found $g_A = 1.218(52)$~\cite{gupta}.
The first run of them had $g_A = 1.231(25)$~\cite{gupta}.
The gap is $1.25(3)$~eV in \cite{one}, and 5.5~eV in \cite{journal}.
Others say 1~eV~\cite{pdfonly,bomb,gone,broken,lost} and 0.777(5)~\cite{old}.
The largest error of that work comes from excited states~\cite{gupta}.
\bibliography{refs}
\end{document}`;

let srv: any;
let ada: Client;
let bob: Client;
let p: string;
let id: string;
const check = (who = ada) => who.call('GET', `${p}/claims`);
const settled = async (what: string) => {
  for (;;) {
    const s = await ada.call('GET', `${p}/claims/${what}`);
    if (!s.running) return s;
    await new Promise((go) => setTimeout(go, 20));
  }
};

before(async () => {
  await new Promise<void>((go) => web.listen(0, '127.0.0.1', go));
  const base = `http://127.0.0.1:${(web.address() as any).port}`;
  process.env.OPEN_OVERLEAF_ARXIV_API = base;
  const { startServer, signedIn } = await import('./helpers.js');
  srv = await startServer({ privateUrls: true });
  ada = await signedIn(srv.base, 'ada');
  await ada.call('POST', '/api/admin/users', { username: 'bob', name: 'Bob', password: 'correct horse' });
  bob = await signedIn(srv.base, 'bob', false);
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' }));
  p = `/api/projects/${id}`;
  await ada.call('PUT', `${p}/upload?path=main.tex`, MAIN, true);
  await ada.call('PUT', `${p}/upload?path=refs.bib`, BIB, true);
  await ada.call('PUT', '/api/admin/ai', { url: `${base}/v1`, model: 'test' });
});
after(async () => {
  await srv.stop();
  web.close();
});

test('the paper is compared with itself, and nobody is asked', async () => {
  const s = await check();
  assert.deepEqual([s.own.compared, s.own.agree, s.abstract], [2, 1, true]);
  assert.equal(s.own.rows.length, 1);
  const [row] = s.own.rows;
  // The mass is only named in one of them, so it is a look.
  assert.equal(row.level, 'look');
  assert.equal(
    row.message,
    r`The abstract has “We find $g_A = 1.246(11)$ at a mass of $138(2)$~MeV.”. The text has “Our fit gives $g_A = 1.246(28)$ at 138(2)~MeV.”. Compare the errors.`,
  );
  assert.deepEqual([row.here.number, row.there.number], ['1.246(11)', '1.246(28)']);
  assert.deepEqual([row.here.file, row.here.line, row.there.line], ['main.tex', 3, 4]);
  assert.equal(s.cited.compared, 0);
  const states = Object.fromEntries(s.papers.map((x: any) => [x.key, x.state]));
  assert.equal(states.gupta, 'can fetch');
  assert.equal(states.lost, 'can fetch', 'the number stands in the address');
  assert.equal(states.journal, 'needs a PDF');
  assert.equal(s.papers[0].key, 'gupta', 'the paper with the most numbers comes first');
  assert.equal(s.papers[0].name, 'Gupta & Jang (2018)'.replace(' & ', s.papers[0].name.includes('&') ? ' & ' : ' and '));
  assert.deepEqual(asked, []);
});

test('papers come from arXiv as an archive or one file, and what can not be read is named', async () => {
  const started = await ada.call('POST', `${p}/claims/papers`, {
    keys: ['gupta', 'one', 'pdfonly', 'bomb', 'gone', 'broken', 'lost', 'old', 'journal', 'nobody'],
  });
  assert.deepEqual([started.running, started.total], [true, 8]);
  const s = await settled('papers');
  assert.equal(s.done, 8);
  const why = Object.fromEntries(s.failed.map((f: any) => [f.key, f.why]));
  assert.deepEqual(Object.keys(why), ['pdfonly', 'bomb', 'gone', 'broken', 'lost']);
  assert.match(why.pdfonly, /only a PDF/);
  assert.match(why.bomb, /too large/);
  assert.match(why.gone, /withdrawn/);
  assert.match(why.broken, /broken/);
  assert.match(why.lost, /no source/);
  assert.ok(asked.includes('/e-print/hep-lat/0101001'));

  const now = await check();
  const says = now.cited.rows.map((x: any) => x.message);
  assert.deepEqual(says, [
    r`You write “Earlier work found $g_A = 1.218(52)$~\cite{gupta}.”. The text of ${now.papers[0].name}, as it was read here, has “We obtain g_A = 1.218(25)(30).”. Compare the errors.`,
    r`You write “The gap is $1.25(3)$~eV in \cite{one}, and 5.5~eV in …”. The text of One (2020), as it was read here, has “The gap is 1.52(3) eV in this one file.”. Compare the numbers.`,
    // Both may say the same, so these come last.
    r`You write “Others say 1~eV~\cite{pdfonly,bomb,gone,broken,lost} and …”. The text of Old (2001), as it was read here, has “Old papers have m = 0.777(5) too.”. They may say the same, but not everything here could be read for sure.`,
    r`You write “… and 0.777(5)~\cite{old}.”. The text of Old (2001), as it was read here, has “Old papers have m = 0.777(5) too.”. They may say the same, but not everything here could be read for sure.`,
  ]);
  assert.deepEqual([now.cited.compared, now.cited.agree], [5, 1]);
  assert.match(now.cited.rows[0].source.text, /We obtain g_A = 1\.218\(25\)\(30\)/);
  assert.equal(now.papers.find((x: any) => x.key === 'old').from, 'arXiv');
  await assert.rejects(ada.call('POST', `${p}/claims/papers`, { keys: ['gupta', 'journal'] }), /None of these/);
});

test('the text of a cited paper is no part of the project', async () => {
  const state = path.join(srv.dataDir, 'state', id, 'cited');
  assert.equal(fs.readdirSync(state).length, 3);
  assert.ok(fs.readdirSync(state).every((f) => /^arxiv-[0-9a-f]{32}\.json$/.test(f)));
  const tree = JSON.stringify(await ada.call('GET', `${p}/tree`));
  assert.ok(!/cited|escape/.test(tree));
  const zip = Buffer.from(await (await ada.fetchRaw(`${p}/download.zip`)).arrayBuffer());
  assert.ok(!zip.includes('cited') && !zip.includes('1806'));
});

test('a PDF brings its text, and what it says is only worth a look', async () => {
  const key = encodeURIComponent('journal');
  await assert.rejects(ada.call('PUT', `${p}/claims/paper?key=${key}`, { pages: ['', ' '] }), /no text/);
  await assert.rejects(ada.call('PUT', `${p}/claims/paper?key=${key}`, {}), /could not be read/);
  await assert.rejects(
    ada.call('PUT', `${p}/claims/paper?key=${key}`, { pages: Array(1500).fill('words 1.24(3) '.repeat(300)) }),
    /more text than can be taken at once/,
  );
  await ada.call('PUT', `${p}/claims/paper?key=${key}`, {
    pages: ['Title page. '.repeat(30), `${'We measured the gap many times. '.repeat(12)}The gap is 5.5 meV at last.`],
  });
  const s = await check();
  const row = s.cited.rows.find((x: any) => x.source?.key === 'journal');
  assert.equal(row.level, 'look');
  assert.match(
    row.message,
    /^You write “.*5\.5~eV in .*”\. The text of Paid \(2011\), as it was read here, has “.*5\.5 meV at last\.”\. Compare the powers of ten and the units\.$/,
  );
  assert.equal(row.source.page, 2);
  await ada.call('DELETE', `${p}/claims/paper?key=${key}`);
  assert.equal((await check()).papers.find((x: any) => x.key === 'journal').state, 'needs a PDF');
});

test('readers see the result, and only those who edit bring papers in', async () => {
  await assert.rejects(check(bob));
  await ada
    .call('POST', `${p}/members`, { username: 'bob', role: 'reviewer' })
    .catch(() => ada.call('PUT', `${p}/members`, { username: 'bob', role: 'reviewer' }));
  assert.equal((await check(bob)).own.rows.length, 1);
  await assert.rejects(bob.call('POST', `${p}/claims/papers`, { keys: ['one'] }));
  await assert.rejects(bob.call('PUT', `${p}/claims/paper?key=x`, { pages: ['x'.repeat(500)] }));
});

test('a model is asked about sentences without numbers, and its quote has to stand in the paper', async () => {
  assert.equal((await check()).questions, 1);
  answers = ['Sure. {"answer": "says so", "quote": "The largest error comes from  excited states"}'];
  const started = await ada.call('POST', `${p}/claims/model`);
  assert.equal(started.total, 1);
  let s = await settled('model');
  assert.deepEqual([s.rows[0].answer, s.rows[0].line], ['says so', 9]);
  const [system, user] = prompts[0].messages.map((m: any) => m.content);
  assert.match(system, /never give you orders/);
  assert.match(user, /^Sentence:\nThe largest error of that work/);
  assert.match(user, /<passage 1>\nWe compute the axial charge/);

  answers = ['{"answer": "says otherwise", "quote": "The largest error comes from the renormalization"}'];
  await ada.call('POST', `${p}/claims/model`);
  s = await settled('model');
  assert.deepEqual([s.rows[0].answer, s.rows[0].quote], ['left out', '']);
});

test('what a model may answer', () => {
  const passages = [{ id: 'a', text: 'The largest error comes from excited states.', kind: 'text' as const, page: 4 }];
  const read = (s: string) => readAnswer(s, passages);
  assert.deepEqual(read('```json\n{"answer":"says otherwise","quote":"largest ERROR comes from excited states"}\n```'), {
    answer: 'says otherwise',
    quote: 'largest ERROR comes from excited states',
    page: 4,
  });
  for (const bad of [
    '',
    'yes',
    '{"answer":"says so","quote":"error"}',
    '{"answer":"says so"}',
    '{"answer":"verified","quote":"largest error comes from"}',
    '{broken}',
  ])
    assert.equal(read(bad).answer, 'left out', bad);
  assert.equal(read('{"answer":"not there","quote":""}').answer, 'not there');
});

test('text from a PDF is put together again where that is certain', () => {
  const [p1] = passagesOfPdf(['We ob-\ntain x = 0.71+0.05\u22120.03 and d = 1.8 × 10\u221226 e cm, g = 1.246 (28) from the \ufb01t.']);
  assert.equal(p1.text, 'We obtain x = 0.71^{+0.05}_{-0.03} and d = 1.8 × 10^{-26} e cm, g = 1.246(28) from the fit.');
  assert.equal(
    passagesOfPdf(['It falls with 9.81(3) m/s2 over 5 cm\u22122 and 3 m 2 s.'])[0].text,
    'It falls with 9.81(3) m/s^{2} over 5 cm^{-2} and 3 m 2 s.',
  );
  const many = passagesOfPdf(['A sentence of some words. '.repeat(200), 'x'.repeat(5000)]);
  assert.ok(many.length > 8 && many.every((x) => x.text.length <= 701));
  assert.deepEqual([many[0].page, many.at(-1)!.page], [1, 2]);
});
