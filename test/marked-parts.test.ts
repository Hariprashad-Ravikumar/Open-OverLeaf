/** Which files are compared for the PDF with the marked changes. A stand-in for latexdiff writes down what it is given. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { markedPdf } from '../server/src/marked.js';
import { signedIn, startServer, tempDir, type Client } from './helpers.js';

// Windows starts only its own kinds of programs by their name, and the stand-in is a script.
const skip = process.platform === 'win32';
const PATH = process.env.PATH;
let bin: string;
let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;

// Like the real one, it refuses two texts of which only one has a preamble.
const STAND_IN = `#!/usr/bin/perl
use strict;
exit 0 if $ARGV[0] eq '--version';
my ($old, $new) = @ARGV[-2, -1];
sub all { local $/; open(my $f, '<', $_[0]) or die "$!"; my $t = <$f>; return defined $t ? $t : '' }
my ($a, $b) = (all($old), all($new));
open(my $said, '>>', "$ENV{PATH_OF_NOTES}/said"); print $said join(' ', map { s{.*/(?:old|new)/}{}r } $old, $new), length($a) ? '' : ' (empty)', "\\n"; close $said;
if (($a =~ /\\\\documentclass/) != ($b =~ /\\\\documentclass/)) { print STDERR 'Either both texts must have preamble or neither text must have the preamble.'; exit 255 }
print $b;
`;
const said = () => {
  const file = path.join(bin, 'said');
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : [];
  fs.rmSync(file, { force: true });
  return [...new Set(lines)].sort();
};

before(async () => {
  bin = await tempDir();
  fs.writeFileSync(path.join(bin, 'latexdiff'), STAND_IN.replace('$ENV{PATH_OF_NOTES}', bin), { mode: 0o755 });
  process.env.PATH = `${bin}:${PATH}`;
  srv = await startServer({ sandbox: 'off' });
  ada = await signedIn(srv.base);
});
after(async () => {
  process.env.PATH = PATH;
  await srv.stop();
});

const words = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `Sentence number ${i + from} says something.`).join('\n');
const main = (more: string) => `\\documentclass{article}\n\\begin{document}\nHi.\n${more}\n\\end{document}\n`;

test('the answers to the reviewers do not take the marked PDF away, and a chapter with a new name is compared with itself', { skip }, async () => {
  const p = `/api/projects/${(await ada.call('POST', '/api/projects', { name: 'Revision', template: 'blank' })).id}`;
  const put = (file: string, body: string) => ada.call('PUT', `${p}/upload?path=${encodeURIComponent(file)}`, body, true);
  await put('main.tex', main('\\input{sec/results}'));
  await put('sec/results.tex', words(20));
  const first = (await ada.call('GET', `${p}/history`))[0].sha;
  await ada.call('POST', `${p}/reply`, { points: [{ reviewer: 'Reviewer 1', text: 'Too short.' }] });
  await ada.call('POST', `${p}/reply/export`, { file: 'response-to-reviewers.tex' });
  await put('cover.tex', main('Dear editor,'));
  await put('refs.bib', '@book{a, title={T}}');
  await put('main.tex', main('\\input{sec/findings}\n\\input{sec/more}'));
  await put('sec/more.tex', 'More words.');
  await put('sec/findings.tex', words(20).replace('number 7 says', 'number 7 now says'));
  await ada.call('DELETE', `${p}/files?path=${encodeURIComponent('sec/results.tex')}`);

  const res = await ada.fetchRaw(`${p}/history/marked.pdf?from=${first}&to=WORKTREE`);
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal(res.headers.get('x-unmarked'), null);
  assert.deepEqual(
    said(),
    ['main.tex main.tex', 'sec/findings.tex sec/findings.tex', 'sec/more.tex sec/more.tex (empty)'],
    'only a new text is compared with nothing',
  );

  const passages = await ada.call('GET', `${p}/reply/passages?from=${first}`);
  assert.deepEqual(
    passages.map((x: any) => [x.file, x.line, x.quote]),
    [
      ['main.tex', 4, '\\input{sec/findings}\n\\input{sec/more}'],
      ['sec/findings.tex', 8, 'Sentence number 7 now says something.'],
      ['sec/more.tex', 1, 'More words.'],
    ],
  );
  // A letter written again takes nothing from the one before.
  await ada.call('POST', `${p}/reply/export`, { file: 'response-to-reviewers.tex', replace: true });
  assert.doesNotMatch(await (await ada.fetchRaw(`${p}/raw?path=response-to-reviewers.tex`)).text(), /providecommand/);
});

test('a chapter that latexdiff cannot compare stays without marks, and the rest is marked', { skip }, async () => {
  const dir = await tempDir();
  const files = (o: Record<string, string>) => new Map(Object.entries(o).map(([f, t]) => [f, Buffer.from(t)]));
  const sub = (t: string) => `\\documentclass[../main]{subfiles}\n\\begin{document}\n${t}\n\\end{document}\n`;
  const doc = (n: string) => `\\documentclass{article}\n\\usepackage{subfiles}\n\\begin{document}\n${n}\n\\subfile{one}\n\\subfile{two}\n\\end{document}\n`;
  const r = await markedPdf(
    path.join(dir, 'work'),
    files({ 'main.tex': doc('A'), 'one.tex': 'Plain once.' }),
    files({ 'main.tex': doc('B'), 'one.tex': sub('One.'), 'two.tex': sub('Two.') }),
    { mainFile: 'main.tex', engine: 'pdflatex', timeoutSec: 60 },
  );
  assert.deepEqual(r.unmarked, ['one.tex']);
  assert.equal(r.pdf.toString('latin1', 0, 5), '%PDF-');
  assert.deepEqual(said(), ['main.tex main.tex', 'one.tex one.tex'], 'a new document with its own preamble is not compared at all');
});
