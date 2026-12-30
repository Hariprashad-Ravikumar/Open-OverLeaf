/** An error leads to the place that someone can change, also when TeX names a file that it wrote itself. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { settlePlaces } from '../shared/logplaces.js';
import { parseTexLog } from '../shared/logparser.js';
import { signedIn, startServer, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base);
});
after(() => srv.stop());

async function errors(files: Record<string, string | Buffer>, mainFile = 'main.tex') {
  const { id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' });
  for (const [f, text] of Object.entries(files))
    await ada.call('PUT', `/api/projects/${id}/upload?path=${encodeURIComponent(f)}`, Buffer.from(text as string), true);
  if (mainFile !== 'main.tex') await ada.call('PATCH', `/api/projects/${id}`, { mainFile });
  const r = await ada.call('POST', `/api/projects/${id}/compile`, {});
  const all = JSON.stringify(r) + (await ada.call('GET', `/api/projects/${id}/output.log`));
  assert.ok(!all.includes(srv.dataDir), 'nobody learns where the server keeps its files');
  return r.entries.filter((e: any) => e.severity === 'error');
}
const doc = (body: string, cls = 'article') => `\\documentclass{${cls}}\n\\begin{document}\n${body}\n\\end{document}\n`;

test('an & in the name of a journal leads to its field in the .bib file', async () => {
  const bib =
    '@article{one, title={T}, author={A. One}, journal={J}, year=2000}\n\n@article{two,\n  title={T},\n  author={B. Two},\n  url={http://x.org/?a&b},\n  journal={Astronomy & Astrophysics},\n  year=2001}\n';
  for (const dir of ['', 'paper/']) {
    const list = await errors(
      { [`${dir}main.tex`]: doc('\\cite{one,two}\\bibliographystyle{plain}\\bibliography{refs}'), [`${dir}refs.bib`]: bib },
      `${dir}main.tex`,
    );
    assert.deepEqual([list[0].message, list[0].file, list[0].line], ['Misplaced alignment tab character &, in the reference two.', `${dir}refs.bib`, 7]);
    assert.match(list[0].hint, /Write \\& for an &/);
  }
});

test('a mistake on a slide with code leads to the slide', async () => {
  const [e] = await errors({
    'main.tex': doc('\\begin{frame}\nOne.\n\\end{frame}\n\\begin{frame}[fragile]\nTwo \\textbff{words}.\n\\verb|x|\n\\end{frame}', 'beamer'),
  });
  assert.deepEqual([e.message, e.file, e.line], ['Undefined control sequence.', 'main.tex', 7]);
});

test('a brace that is never closed leads to that brace', async () => {
  for (const command of ['footnote', 'emph', 'section']) {
    const one = `Fine {start}.\n\nHere\\${command}{forgot to   close, $x_1$ and \\LaTeX{} text\nthat goes on.\n\nNew paragraph.\n`;
    const [e] = await errors({ 'main.tex': doc('Hi.\n\\include{one}'), 'one.tex': one });
    assert.deepEqual([e.file, e.line], ['one.tex', 3], JSON.stringify(e));
    assert.match(e.message, /never closed/);
    assert.match(e.context, /^File ended while scanning[^]*Runaway argument/);
  }
  const [main] = await errors({ 'main.tex': doc('Hi.\n\nHere\\footnote{forgot to close.') });
  assert.deepEqual([main.file, main.line], ['main.tex', 5], JSON.stringify(main));
});

test('a file in an old encoding in a new project says what to do', async () => {
  const [e] = await errors({ 'main.tex': doc('Hi.\n\\input{one}'), 'one.tex': Buffer.from('M\xfcnchen\n', 'latin1') });
  assert.deepEqual([e.file, e.line], ['one.tex', 1]);
  assert.match(e.hint, /old text encoding. Open it and type something/);
  const [b] = await errors({
    'main.tex': doc('\\cite{a}\\bibliographystyle{plain}\\bibliography{refs}'),
    'refs.bib': Buffer.from('\n@book{a, title={T}, author={M\xfcller, A.}, year=2000, publisher={P}}', 'latin1'),
  });
  assert.deepEqual([b.file, b.line], ['refs.bib', 2]);
  assert.match(b.hint, /old text encoding/);
});

test('a file that is not in the project is named and leads nowhere', () => {
  const log =
    '/srv/data/builds/x/main.toc:3: Undefined control sequence.\nl.3 \\foo\n\n/usr/share/tex/a.sty:9: Oops at /srv/data/builds/x/main.aux.\nl.9 x\n\n./main.tex:4: Undefined control sequence.\nl.4 \\bar\n\n';
  const places = {
    mainFile: 'main.tex',
    files: ['main.tex'],
    read: ['main.tex'],
    text: () => '',
    made: () => null,
    roots: ['/srv/data/builds/x', '/srv/data/projects/x'],
  };
  const list = settlePlaces(parseTexLog(log, '/srv/data/projects/x'), places);
  assert.deepEqual(
    list.map((e) => [e.file, e.line, e.message]),
    [
      ['main.toc', null, 'Undefined control sequence.'],
      ['a.sty', null, 'Oops at main.aux.'],
      ['main.tex', 4, 'Undefined control sequence.'],
    ],
  );
  assert.match(list[0].context, /In main\.toc, line 3, which is not a file of this project/);
});
