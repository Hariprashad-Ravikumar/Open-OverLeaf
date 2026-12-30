import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, signedIn, type Client } from './helpers.js';

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readLog } from '../server/src/compile.js';
import { parseTexLog } from '../shared/logparser.js';

test('TeX logs preserve UTF-8 diagnostics and tolerate legacy lines', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tex-log-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const message = 'LaTeX Error: Unicode character α (U+03B1)';
  const data = Buffer.concat([Buffer.from(`./café.tex:7: ${message}\n\n`), Buffer.from('./old.tex:9: café\n', 'latin1')]);
  fs.writeFileSync(path.join(dir, 'paper.log'), data);
  const entries = parseTexLog(readLog(dir, 'paper'), dir);
  assert.equal(entries[0].message, message);
  assert.equal(entries[0].file, 'café.tex');
  assert.equal(entries[0].line, 7);
  assert.equal(entries[1].message, 'café');
});

let srv: Awaited<ReturnType<typeof startServer>>;
let c: Client;
let id: string;

before(async () => {
  srv = await startServer();
  c = await signedIn(srv.base);
  ({ id } = await c.call('POST', '/api/projects', { name: 'Paper & notes', template: 'article' }));
});
after(async () => srv.stop());

test('a new project from the article template has its files', async () => {
  const p = await c.call('GET', `/api/projects/${id}`);
  const files = p.tree.filter((e: any) => e.type === 'file').map((e: any) => e.path);
  assert.deepEqual(files.sort(), ['main.tex', 'references.bib']);
  assert.equal(p.mainFile, 'main.tex');
  assert.equal(p.role, 'owner');
  const main = await (await c.fetchRaw(`/api/projects/${id}/raw?path=main.tex`)).text();
  assert.match(main, /\\title\{Paper \\& notes\}/);
});

test('compiles to a PDF with the bibliography and no errors', async () => {
  const r = await c.call('POST', `/api/projects/${id}/compile`, {});
  assert.equal(r.status, 'success', JSON.stringify(r.entries.filter((e: any) => e.severity === 'error')));
  assert.equal(r.pdf, true);
  assert.ok(r.pages >= 1);
  const pdf = await c.fetchRaw(`/api/projects/${id}/output.pdf`);
  assert.equal(pdf.status, 200);
  const bytes = Buffer.from(await pdf.arrayBuffer());
  assert.equal(bytes.subarray(0, 4).toString(), '%PDF');
  // No undefined citations: BibTeX ran.
  assert.ok(!r.entries.some((e: any) => /Citation .* undefined/.test(e.message)), JSON.stringify(r.entries));
});

test('SyncTeX maps source to PDF and back', async () => {
  const fwd = await c.call('GET', `/api/projects/${id}/synctex/forward?file=main.tex&line=27&column=0`);
  assert.ok(fwd.length >= 1, 'forward search found a box');
  const box = fwd[0];
  const back = await c.call('GET', `/api/projects/${id}/synctex/backward?page=${box.page}&x=${box.h + 2}&y=${box.v - 2}`);
  assert.equal(back.file, 'main.tex');
  assert.ok(Math.abs(back.line - 27) <= 3, `line ${back.line}`);
});

test('errors come back with file, line and a hint', async () => {
  await c.call(
    'PUT',
    `/api/projects/${id}/upload?path=broken.tex`,
    Buffer.from('\\documentclass{article}\n\\begin{document}\nHello\n\\badcommand\nx_1\n\\end{document}\n'),
    true,
  );
  await c.call('PATCH', `/api/projects/${id}`, { mainFile: 'broken.tex' });
  const r = await c.call('POST', `/api/projects/${id}/compile`, {});
  assert.equal(r.status, 'failure');
  const err = r.entries.find((e: any) => e.severity === 'error' && /Undefined control sequence/.test(e.message));
  assert.ok(err, JSON.stringify(r.entries));
  assert.equal(err.file, 'broken.tex');
  assert.equal(err.line, 4);
  assert.ok(err.hint);
  const math = r.entries.find((e: any) => /Missing \$ inserted/.test(e.message));
  assert.ok(math);
  assert.equal(math.line, 5);
  await c.call('PATCH', `/api/projects/${id}`, { mainFile: 'main.tex' });
});

test('a document with \\include in subfolders compiles', async () => {
  const { id: tid } = await c.call('POST', '/api/projects', { name: 'Thesis', template: 'thesis' });
  const r = await c.call('POST', `/api/projects/${tid}/compile`, {});
  assert.equal(
    r.status,
    'success',
    JSON.stringify(
      r.entries.filter((e: any) => e.severity !== 'typesetting'),
      null,
      1,
    ),
  );
  const back = await c.call('GET', `/api/projects/${tid}/synctex/forward?file=chapters/background.tex&line=5`);
  assert.ok(back.length >= 1);
  const wc = await c.call('GET', `/api/projects/${tid}/wordcount`);
  assert.ok(wc.words > 40 && wc.words < 120, String(wc.words));
  assert.deepEqual(wc.files.sort(), ['chapters/background.tex', 'chapters/introduction.tex', 'main.tex']);
});

test('xelatex and the slides template work', async () => {
  const { id: bid } = await c.call('POST', '/api/projects', { name: 'Talk', template: 'beamer' });
  await c.call('PATCH', `/api/projects/${bid}`, { compiler: 'xelatex' });
  const r = await c.call('POST', `/api/projects/${bid}/compile`, {});
  assert.equal(r.status === 'success' || r.status === 'failure', true);
  assert.equal(r.pdf, true, JSON.stringify(r.entries.slice(0, 5)));
});

test('a missing package gets an install hint and shell escape is off', async () => {
  const { id: xid } = await c.call('POST', '/api/projects', { name: 'X', template: 'blank' });
  await c.call(
    'PUT',
    `/api/projects/${xid}/upload?path=main.tex`,
    Buffer.from('\\documentclass{article}\n\\usepackage{doesnotexist}\n\\begin{document}\n\\immediate\\write18{touch pwned}\nHi\n\\end{document}\n'),
    true,
  );
  const r = await c.call('POST', `/api/projects/${xid}/compile`, {});
  const e = r.entries.find((x: any) => /doesnotexist\.sty/.test(x.message));
  assert.ok(e, JSON.stringify(r.entries));
  assert.match(e.hint, /doesnotexist\.sty\. Upload it/);
  assert.deepEqual([e.file, e.line], ['main.tex', 2], 'where it is loaded, and not where TeX noticed');
  const tree = await c.call('GET', `/api/projects/${xid}/tree`);
  assert.ok(!tree.some((f: any) => f.path === 'pwned'));
});

test('documents cannot read files outside the project', async () => {
  const { id: sid } = await c.call('POST', '/api/projects', { name: 'Snoop', template: 'blank' });
  await c.call(
    'PUT',
    `/api/projects/${sid}/upload?path=main.tex`,
    Buffer.from('\\documentclass{article}\n\\begin{document}\n\\input{/etc/hostname}\n\\input{../../open-overleaf.db}\n\\end{document}\n'),
    true,
  );
  const r = await c.call('POST', `/api/projects/${sid}/compile`, {});
  const errs = r.entries
    .filter((e: any) => e.severity === 'error')
    .map((e: any) => e.message)
    .join('\n');
  assert.match(errs, /not found|can't|not allowed|forbidden/i, errs);
  const text = await (await c.fetchRaw(`/api/projects/${sid}/output.log`)).text();
  assert.ok(!text.includes('SQLite format'), 'database was not read');
});

for (const template of fs.readdirSync('templates'))
  test(`the ${template} template compiles without errors and has a picture`, async () => {
    const { id } = await c.call('POST', '/api/projects', { name: `Test & ${template}`, template });
    const r = await c.call('POST', `/api/projects/${id}/compile`, {});
    assert.equal(r.status, 'success', JSON.stringify(r.entries.filter((e: any) => e.severity === 'error')));
    assert.ok(!r.entries.some((e: any) => /undefined|not found/i.test(e.message)), JSON.stringify(r.entries));
    // The example has a button of its own and is not in the list of templates.
    if (template !== 'example') assert.ok(fs.existsSync(`client/public/templates/${template}.webp`), 'run scripts/template-pictures.py');
  });

test('a main document in a subfolder finds its files next to it, and from the top folder', async () => {
  const { id: sid } = await c.call('POST', '/api/projects', { name: 'Subfolder', template: 'blank' });
  const put = (p: string, s: string) => c.call('PUT', `/api/projects/${sid}/upload?path=${p}`, Buffer.from(s), true);
  await put('paper/own.sty', '\\newcommand\\hello{Hello}');
  await put('paper/refs.bib', '@book{knuth, author={Knuth, Donald}, title={The TeXbook}, year={1984}, publisher={Addison}}');
  await put('paper/parts/one.tex', '\\section{One}\\hello{} \\cite{knuth} \\input{parts/deep}');
  await put('paper/parts/deep.tex', 'Deep text.\n\nMore of it.\n');
  await put('shared/top.tex', 'From the top.');
  await put(
    'paper/paper.tex',
    '\\documentclass{article}\n\\usepackage{own}\n\\begin{document}\n\\include{parts/one}\n\\input{shared/top}\n\\bibliographystyle{plain}\\bibliography{refs}\n\\end{document}\n',
  );
  await c.call('PATCH', `/api/projects/${sid}`, { mainFile: 'paper/paper.tex' });
  const r = await c.call('POST', `/api/projects/${sid}/compile`, {});
  assert.equal(r.status, 'success', JSON.stringify(r.entries));
  assert.ok(!r.entries.some((e: any) => /Citation .* undefined/.test(e.message)), JSON.stringify(r.entries));
  const [box] = await c.call('GET', `/api/projects/${sid}/synctex/forward?file=paper/parts/deep.tex&line=1&column=0`);
  assert.ok(box, 'forward search found a box');
  const back = await c.call('GET', `/api/projects/${sid}/synctex/backward?page=${box.page}&x=${box.h + 2}&y=${box.v - 2}`);
  assert.equal(back.file, 'paper/parts/deep.tex');
  const count = await c.call('GET', `/api/projects/${sid}/wordcount`);
  assert.deepEqual(count.files.sort(), ['paper/paper.tex', 'paper/parts/deep.tex', 'paper/parts/one.tex', 'shared/top.tex']);
  const part = await c.call('POST', `/api/projects/${sid}/compile`, { only: 'paper/parts/deep.tex' });
  assert.equal(part.part, 'parts/one', JSON.stringify(part.entries));
  await put('paper/parts/deep.tex', '\\oops');
  const bad = await c.call('POST', `/api/projects/${sid}/compile`, {});
  const err = bad.entries.find((e: any) => /Undefined control sequence/.test(e.message));
  assert.equal(err.file, 'paper/parts/deep.tex');
});
