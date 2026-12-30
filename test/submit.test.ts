import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from 'fflate';
import { stripComments, checkSubmission, type Finding } from '../shared/submit.js';
import { startServer, signedIn, type Client } from './helpers.js';

test('comments go, and everything TeX would print stays the same', () => {
  const src = [
    '% a secret note to my co-author',
    '\\documentclass{article} % draft',
    'Growth was 5\\% last year. % is this right?',
    'A line that must not gain a space%',
    'after it.',
    '   % an indented note',
    'See \\url{https://example.org/a%20b} and \\verb|100% raw|. % gone',
    '\\\\% after a line break',
    '\\begin{verbatim}',
    'keep % this',
    '\\end{verbatim}',
    '\\begin{comment}',
    'a whole hidden paragraph',
    '\\end{comment}',
    'Done.',
  ].join('\n');
  assert.equal(
    stripComments(src),
    [
      '%',
      '\\documentclass{article} %',
      'Growth was 5\\% last year. %',
      'A line that must not gain a space%',
      'after it.',
      '   %',
      'See \\url{https://example.org/a%20b} and \\verb|100% raw|. %',
      '\\\\%',
      '\\begin{verbatim}',
      'keep % this',
      '\\end{verbatim}',
      'Done.',
    ].join('\n'),
  );
});

const files = (list: Record<string, string>) => Object.entries(list).map(([path, text]) => ({ path, size: text.length, text }));
const titles = (f: Finding[]) => f.map((x) => `${x.level}: ${x.title}`);

test('the check names what arXiv turns papers away for', () => {
  const r = checkSubmission({
    mainFile: 'main.tex',
    compiler: 'pdflatex',
    status: 'success',
    entries: [{ severity: 'warning', message: "Reference `fig:gone' on page 1 undefined", file: 'main.tex', line: 9 }],
    files: files({
      'main.tex':
        '\\documentclass{article}\n\\usepackage{minted}\n\\date{\\today}\n\\begin{document}\n\\includegraphics{my figure}\n\\bibliography{refs}\n\\end{document}',
      'my figure.png': 'x',
      'refs.bib': '@article{a}',
      'old.tex': 'not used',
    }),
    used: ['main.tex', 'my figure.png'],
    bbl: null,
  });
  const t = titles(r.arxiv).join('\n');
  assert.match(t, /problem: 1 file name arXiv does not accept/);
  assert.match(t, /advice: The bibliography has not been built/);
  assert.match(t, /problem: 1 reference points nowhere/);
  assert.match(t, /problem: minted/);
  assert.match(t, /advice: The date will change/);
  assert.equal(r.unused.join(), 'old.tex');
});

test('suggestions nobody decided about are named', () => {
  const r = checkSubmission({ mainFile: 'main.tex', compiler: 'pdflatex', status: 'success', entries: [], files: [], used: [], bbl: null, undecided: 2 });
  assert.match(r.arxiv[0].title, /^2 suggestions are not decided/);
});

test('a clean paper passes, and the accessibility list says where to add what', () => {
  const r = checkSubmission({
    mainFile: 'main.tex',
    compiler: 'pdflatex',
    status: 'success',
    entries: [],
    files: files({
      'main.tex': [
        '\\documentclass{article}',
        '\\usepackage{graphicx,hyperref}',
        '\\begin{document}',
        '\\section{One}',
        '\\subsubsection{Too deep}',
        '% \\includegraphics{commented}',
        '\\includegraphics[width=3cm]{plot}',
        '\\includegraphics[alt={Two curves that cross}, width=3cm]{plot2}',
        '\\end{document}',
      ].join('\n'),
      'plot.pdf': 'x',
      'plot2.pdf': 'x',
    }),
    used: ['main.tex', 'plot.pdf', 'plot2.pdf'],
    bbl: null,
  });
  assert.deepEqual(
    r.arxiv.filter((f) => f.level === 'problem'),
    [],
  );
  const alt = r.access.find((f) => /no description/.test(f.title))!;
  assert.deepEqual(alt.places, [{ file: 'main.tex', line: 7 }]);
  assert.match(titles(r.access).join('\n'), /tagged/i);
  assert.deepEqual(r.access.find((f) => /skips a level/.test(f.title))!.places, [{ file: 'main.tex', line: 5 }]);
});

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let id: string;
before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base);
  ({ id } = await ada.call('POST', '/api/projects', { name: 'My paper', template: 'article' }));
  await ada.call('PUT', `/api/projects/${id}/upload?path=notes/ideas.txt`, Buffer.from('private ideas'), true);
  const main = await (await ada.fetchRaw(`/api/projects/${id}/raw?path=main.tex`)).text();
  await ada.call('PUT', `/api/projects/${id}/upload?path=main.tex`, Buffer.from(main.replace('\\begin{document}', '% SECRET\n\\begin{document}')), true);
});
after(() => srv.stop());

test('the package holds what the paper needs, its bibliography, and no comments', async () => {
  const check = await ada.call('GET', `/api/projects/${id}/submission`);
  assert.equal(check.status, 'success');
  assert.ok(check.unused.includes('notes/ideas.txt'));
  const res = await ada.fetchRaw(`/api/projects/${id}/submission.zip`);
  assert.equal(res.headers.get('content-type'), 'application/zip');
  const zip = unzipSync(new Uint8Array(await res.arrayBuffer()));
  assert.deepEqual(Object.keys(zip).sort(), ['main.bbl', 'main.tex', 'references.bib']);
  assert.doesNotMatch(strFromU8(zip['main.tex']), /SECRET/);
  const all = unzipSync(new Uint8Array(await (await ada.fetchRaw(`/api/projects/${id}/submission.zip?comments=1&all=1`)).arrayBuffer()));
  assert.match(strFromU8(all['main.tex']), /SECRET/);
  assert.ok(all['notes/ideas.txt']);
});

test('two people who check at the same time get the same right answer', async () => {
  await ada.call('PUT', `/api/projects/${id}/upload?path=extra.txt`, String(Date.now()), true);
  const url = `/api/projects/${id}/submission`;
  const first = ada.call('GET', url);
  await new Promise((r) => setTimeout(r, 300));
  const [a, b] = await Promise.all([first, ada.call('GET', url)]);
  assert.equal(a.status, 'success');
  assert.deepEqual(a, b);
});

test('files in an old encoding and style files go into the package as they are', async () => {
  const p = `/api/projects/${(await ada.call('POST', '/api/projects', { name: 'Old', template: 'blank' })).id}`;
  const old = Buffer.from('\\documentclass{article}\\usepackage[latin1]{inputenc}\\usepackage{mine}\\begin{document}caf\xe9 % x\n\\end{document}\n', 'latin1');
  const sty = '{\\catcode`\\%=12 \\gdef\\mypct{%}}\n';
  await ada.call('PUT', `${p}/upload?path=main.tex`, old as unknown as string, true);
  await ada.call('PUT', `${p}/upload?path=mine.sty`, sty, true);
  const zip = unzipSync(new Uint8Array(await (await ada.fetchRaw(`${p}/submission.zip`)).arrayBuffer()));
  assert.deepEqual(Buffer.from(zip['main.tex']), old);
  assert.equal(Buffer.from(zip['mine.sty']).toString(), sty);
});
