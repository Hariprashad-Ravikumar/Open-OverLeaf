/** What people see of a compile while TeX is still at work, and what the pages are said to be made from. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Made } from '../server/src/compile.js';
import type { NotesAnswer } from '../shared/notes.js';
import { signedIn, startServer, tempDir, waitFor, type Client } from './helpers.js';
import { dragged, wordsOf } from './paper.js';

/** Stands in for latexmk: it says that the second run begins and cuts off the big PDF of the first at the same moment, as pdfTeX does. */
const LATEXMK = `#!/bin/sh
for a; do case "$a" in -outdir=*) out="\${a#-outdir=}" ;; esac; done
echo "Run number 1 of rule 'pdflatex'"
head -c 80000000 /dev/zero > "$out/main.pdf"; echo "%%EOF" >> "$out/main.pdf"
echo "Run number 2 of rule 'pdflatex'"
sleep 0.0$1
: > "$out/main.pdf"
head -c 300000 /dev/zero | tr '\\0' 'x'
printf '%%PDF the second %%%%EOF' > "$out/main.pdf"
echo "Output written on main.pdf (1 page, 10 bytes)." > "$out/main.log"
`;

// It has a script in place of latexmk, and Windows starts only its own kinds of programs by their name.
test('a PDF that TeX cuts off while it is being copied holds up nobody', { skip: process.platform === 'win32' }, async () => {
  const dir = await tempDir();
  for (const d of ['bin', 'paper', 'build']) fs.mkdirSync(path.join(dir, d));
  fs.writeFileSync(path.join(dir, 'bin', 'latexmk'), LATEXMK.replace('$1', '1'), { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'paper', 'main.tex'), '\\documentclass{article}');
  const script = `
    import { compile } from ${JSON.stringify(path.resolve('server/src/compile.ts'))};
    const partial = [];
    const r = await compile({ projectDir: ${JSON.stringify(path.join(dir, 'paper'))}, buildDir: ${JSON.stringify(path.join(dir, 'build'))},
      mainFile: 'main.tex', engine: 'pdflatex', timeoutSec: 10, shellEscape: false, onPartial: (id) => partial.push(id) });
    console.log(JSON.stringify([r.status, r.pdf, partial.length]));`;
  // In a process of its own, since a frozen one can't even stop its own test.
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    env: { ...process.env, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}` },
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
  await new Promise((r) => child.on('close', r));
  clearTimeout(timer);
  assert.equal(out.trim(), '["success",true,0]', 'it ends, and half a PDF is shown to nobody');
  assert.equal(fs.readFileSync(path.join(dir, 'build', 'served', 'main.pdf'), 'utf8'), '%PDF the second %%EOF');
  assert.deepEqual(
    fs.readdirSync(path.join(dir, 'build', 'served')).filter((f) => f.endsWith('.tmp')),
    [],
  );
});

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let p: string;
let id: string;
const put = (file: string, text: string) => ada.call('PUT', `${p}/upload?path=${file}`, Buffer.from(text), true);
const served = (file: string) => path.join(srv.dataDir, 'builds', id, 'served', file);
const made = () => JSON.parse(fs.readFileSync(served('main.made.json'), 'utf8')) as Made;
const newProject = async () => {
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' }));
  p = `/api/projects/${id}`;
};

before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base);
});
after(() => srv.stop());

test('someone types while TeX runs, and the page still leads to the right paragraph', async () => {
  await newProject();
  // Counting takes TeX a while, so there is time to type.
  const slow = '\\newcount\\n \\loop\\ifnum\\n<9000000 \\advance\\n by 1 \\repeat';
  const text = (more: string) =>
    `\\documentclass{article}\n\\begin{document}\n${more}${slow}\nThe first paragraph is about waves.\n\nThe second paragraph is about tea.\n\\label{a}\\ref{a}\n\\end{document}\n`;
  await put('main.tex', text(''));
  const running = ada.call('POST', `${p}/compile`, {});
  await waitFor(() => fs.existsSync(path.join(srv.dataDir, 'builds', id, 'main.log')), 20_000);
  const typed = text('A new paragraph\nof several\nlines\nabout\nnothing\nmuch.\n\n');
  await put('main.tex', typed);
  assert.equal((await running).status, 'success');
  const words = wordsOf(served('main.pdf'));
  assert.ok(
    words.some((w) => w.text === 'nothing'),
    'TeX ran again with the new text',
  );
  assert.equal(made().texts['main.tex'], typed);
  const at = dragged(words, 'tea.');
  const par = await ada.call('GET', `${p}/paragraph?page=1&x=${at.x}&y=${at.y}`);
  assert.match(par.text, /about tea/);
});

test('failing twice leaves the pages and what they were made from alone', async () => {
  await newProject();
  const good = '\\documentclass{article}\n\\begin{document}\nSome words that somebody selects.\n\\end{document}\n';
  await put('main.tex', good);
  const first = await ada.call('POST', `${p}/compile`, {});
  const { note } = await ada.call('POST', `${p}/notes`, { ...dragged(wordsOf(served('main.pdf')), 'somebody'), body: 'Who?' });
  await put('main.tex', good.replace('\\begin{document}', '\\input{nothing}\n\n\n\\begin{document}\n\\stop'));
  for (let i = 0; i < 2; i++) {
    const r = await ada.call('POST', `${p}/compile`, { stopOnError: true });
    assert.deepEqual([r.status, r.pdf], ['error', true], `compile ${i + 1}`);
    assert.deepEqual([made().id, made().texts['main.tex']], [first.buildId, good]);
    assert.deepEqual((await ada.call<NotesAnswer>('GET', `${p}/notes`)).notes[0].boxes, note.boxes);
  }
});

test('a compile that has nothing to do keeps the pages', async () => {
  await newProject();
  const first = await ada.call('POST', `${p}/compile`, {});
  const second = await ada.call('POST', `${p}/compile`, {});
  assert.deepEqual([second.status, second.pdf, second.pages], ['success', true, first.pages]);
  assert.equal(made().id, first.buildId);
  // Somebody cleared only the copies, or they come from an older version of this app.
  fs.rmSync(path.dirname(served('main.pdf')), { recursive: true });
  assert.equal((await ada.call('POST', `${p}/compile`, {})).pdf, true);
  assert.ok(made().texts['main.tex']);
});
