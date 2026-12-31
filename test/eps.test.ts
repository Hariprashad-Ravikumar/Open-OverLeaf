/** Pictures in EPS files: converted inside the sandbox where Ghostscript is there, and never left out without a word. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { epsLeftOut, NO_EPS } from '../shared/logparser.js';
import { verdict } from '../shared/moving.js';
import { signedIn, startServer, tempDir, type Client } from './helpers.js';

const before = { PATH: process.env.PATH!, TEXMFHOME: process.env.TEXMFHOME };
const has = (cmd: string) => before.PATH.split(path.delimiter).some((d) => fs.existsSync(path.join(d, cmd)));
const stops: (() => unknown)[] = [];
after(async () => {
  for (const stop of stops) await stop();
  process.env.PATH = before.PATH;
  if (before.TEXMFHOME === undefined) delete process.env.TEXMFHOME;
  else process.env.TEXMFHOME = before.TEXMFHOME;
});

/** A server on a machine whose Ghostscript is `script`, or that has none. The sandbox lets TeX read TEXMFHOME, so the stand-in lies there. */
async function serverWith(script: string | null, extra: Record<string, unknown> = {}) {
  const home = await tempDir();
  let PATH = before.PATH;
  if (script) fs.writeFileSync(path.join(home, 'gs'), script, { mode: 0o755 });
  else if (has('gs')) {
    PATH = await tempDir();
    for (const dir of before.PATH.split(path.delimiter).reverse())
      for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
        fs.rmSync(path.join(PATH, f), { force: true });
        if (f !== 'gs') fs.symlinkSync(path.join(dir, f), path.join(PATH, f));
      }
  }
  Object.assign(process.env, { PATH: `${home}${path.delimiter}${PATH}`, TEXMFHOME: home });
  const srv = await startServer(extra);
  stops.push(srv.stop);
  return { srv, home, c: await signedIn(srv.base) };
}
async function paper(c: Client, files: Record<string, string>, set: Record<string, string> = {}) {
  const { id } = await c.call('POST', '/api/projects', { name: 'Paper', template: 'blank' });
  const put = (f: string, text: string) => c.call('PUT', `/api/projects/${id}/upload?path=${encodeURIComponent(f)}`, Buffer.from(text), true);
  for (const [f, text] of Object.entries(files)) await put(f, text);
  if (Object.keys(set).length) await c.call('PATCH', `/api/projects/${id}`, set);
  return { id, put, compile: (body = {}) => c.call('POST', `/api/projects/${id}/compile`, body) };
}
const eps = (word: string, box = '10 20 110 70', end = '') =>
  `%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: ${box}\n/Helvetica findfont 12 scalefont setfont\n20 30 moveto (${word}) show\nshowpage\n${end}%%EOF\n`;
const doc = (body: string, pre = '') => `\\documentclass{article}\n\\usepackage{graphicx}${pre}\n\\begin{document}\nHi.\n${body}\n\\end{document}\n`;

/** Writes a picture as wide as the words it was called with are many, and notes what it was asked to do. */
const STAND_IN = (notes: string) => `#!/usr/bin/perl
use strict;
my ($out) = map { /^-sOutputFile=(.*)/ ? $1 : () } @ARGV;
my ($in) = grep { /\\.eps$/i } @ARGV;
open(my $f, '<', $in) or exit 1; local $/; my $t = <$f>;
print STDERR "asked: @ARGV\\n" . join('', $t =~ /^(%%BoundingBox:.*\\n)/m);
exit 1 if $t =~ /broken/;
$out =~ s/%%/%/g;
my $pdf = "%PDF-1.4\\n"; my @at;
for my $o ('<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 50]/Resources<<>>>>') {
  push @at, length $pdf; $pdf .= scalar(@at) . " 0 obj\\n$o\\nendobj\\n";
}
my $x = length $pdf; $pdf .= "xref\\n0 4\\n0000000000 65535 f \\n" . join('', map { sprintf "%010d 00000 n \\n", $_ } @at) . "trailer\\n<</Size 4/Root 1 0 R>>\\nstartxref\\n$x\\n%%EOF\\n";
open(my $g, '>', $out) or exit 1; print $g $pdf; close $g;
${notes}
`;

for (const compiler of ['pdflatex', 'lualatex'])
  test(`${compiler} converts EPS pictures inside the sandbox, and nothing else may run`, async (t) => {
    const { srv, c } = await serverWith(STAND_IN(''));
    if (!srv.core.sandboxed) return t.skip('there is no sandbox here');
    const commands = ['touch pwned', 'repstopdf --outfile=../x.pdf fig/pic.eps', 'repstopdf --outfile=x.pdf /etc/a.eps', 'repstopdf --gscmd=touch fig/pic.eps'];
    const p = await paper(
      c,
      {
        'main.tex': doc(
          `\\includegraphics{fig/pic.eps}\n\\graphicspath{{fig/}}\\includegraphics[width=2cm]{pic}\n\\includegraphics{two words}\n${commands
            .map((x) => (compiler === 'lualatex' ? `\\directlua{os.execute('${x}')}` : `\\immediate\\write18{${x}}`))
            .join('\n')}`,
        ),
        'fig/pic.eps': eps('Kestrel'),
        'two words.eps': eps('Merlin', '(atend)', '%%Trailer\n%%BoundingBox: 1 2 3 4\n'),
      },
      { compiler },
    );
    const r = await p.compile();
    assert.deepEqual([r.status, r.entries], ['success', []], r.output.slice(-1500));
    const log = String(await c.call('GET', `/api/projects/${p.id}/output.log`));
    assert.match(log, /pic-eps-converted-to\.pdf Graphic file \(type pdf\)/);
    assert.equal(r.output.match(/asked: .*pic\.eps/g)?.length, 1, 'once, and then it is there');
    if (compiler === 'pdflatex') assert.match(log, /runsystem\(touch pwned\)\.\.\.disabled/);
    assert.match(r.output, /%%BoundingBox: 1 2 3 4\n/, 'a size at the end of the file is found');
    const names = [srv.core.dir(p.id), srv.core.buildDir(p.id)].flatMap((d) => fs.readdirSync(d, { recursive: true, encoding: 'utf8' }));
    assert.deepEqual(
      names.filter((f) => /pwned|(^|\/)x\.pdf$/.test(f)),
      [],
    );
    assert.deepEqual(
      fs
        .readdirSync(srv.core.dir(p.id))
        .filter((f) => f !== '.git')
        .sort(),
      ['fig', 'main.tex', 'two words.eps'],
      'the project gets no files',
    );

    // Another picture under the same name is taken along, also when the paper starts from its frozen preamble.
    await p.compile();
    await p.put('fig/pic.eps', eps('Hobby'));
    const again = await p.compile();
    assert.match(again.output, /asked: .*pic\.eps/);
    assert.equal(again.status, 'success');

    const { report } = await c.call('GET', `/api/projects/${p.id}/submission`).then((x) => ({ report: x }));
    assert.ok(report.used.includes('fig/pic.eps') && report.used.includes('two words.eps'), 'the package holds the pictures themselves');
  });

test('a paper in a folder finds its EPS pictures, and one that is broken is an error at its line', async (t) => {
  const { srv, c } = await serverWith(STAND_IN(''));
  if (!srv.core.sandboxed) return t.skip('there is no sandbox here');
  const p = await paper(
    c,
    { 'paper/main.tex': doc('\\includegraphics{a}\n\\includegraphics{b.eps}'), 'paper/a.eps': eps('x'), 'paper/b.eps': eps('broken') },
    { mainFile: 'paper/main.tex' },
  );
  const r = await p.compile();
  assert.equal(r.status, 'failure');
  assert.deepEqual(
    r.entries.map((e: any) => [e.message, e.file, e.line]),
    [[`The picture paper/b.eps is not in the PDF, because ${NO_EPS.failed.why}.`, 'paper/main.tex', 6]],
  );
});

for (const compiler of ['pdflatex', 'xelatex'])
  test(`without Ghostscript, ${compiler} says at its line that an EPS picture is not in the PDF`, async () => {
    const { c } = await serverWith(null);
    const p = await paper(c, { 'main.tex': doc('\\includegraphics{fig/pic.eps}\n\n\\includegraphics{fig/pic}'), 'fig/pic.eps': eps('Kestrel') }, { compiler });
    const r = await p.compile();
    assert.notEqual(r.status, 'success');
    const said = r.entries.filter((e: any) => e.message === `The picture fig/pic.eps is not in the PDF, because ${NO_EPS.missing.why}.`);
    assert.deepEqual(
      said.map((e: any) => [e.severity, e.file, e.line, e.hint]).sort((a: any, b: any) => a[2] - b[2]),
      [5, 7].map((line) => ['error', 'main.tex', line, NO_EPS.missing.todo]),
      JSON.stringify(r.entries),
    );
    assert.notEqual(verdict(r).kind, 'ok');
    assert.match(verdict(r).text, /The picture fig\/pic\.eps is not in the PDF/);
    const check = await c.call('GET', `/api/projects/${p.id}/submission`);
    assert.equal(check.arxiv.find((f: any) => /compile/.test(f.title)).level, 'problem');
    // Boxes in place of all pictures are no news in a draft.
    if (compiler === 'pdflatex') assert.deepEqual((await p.compile({ draft: true })).entries, []);
  });

test('where a picture that was left out is shown', () => {
  const text = doc('% \\includegraphics{a.eps}\n\\input{two}\n\\epsfig{file=c.eps}');
  const files: Record<string, string> = { 'main.tex': text, 'two.tex': '\n\\includegraphics*[width=1cm]{ fig/a }\n' };
  const list = epsLeftOut(
    [],
    NO_EPS.browser,
    ['main.tex', 'two.tex', 'fig/a.eps', 'c.eps', 'd.eps'],
    ['main.tex', 'two.tex', 'fig/a.eps', 'c.eps'],
    (f) => files[f] ?? null,
  );
  assert.deepEqual(
    list.map((e) => [/picture (\S+)/.exec(e.message)![1], e.file, e.line]),
    [
      ['c.eps', 'main.tex', 7],
      ['fig/a.eps', 'two.tex', 2],
    ],
  );
  const draft = { ...files, 'main.tex': text.replace('{article}', '[draft]{article}') };
  assert.deepEqual(
    epsLeftOut([], NO_EPS.browser, ['fig/a.eps'], ['main.tex', 'two.tex', 'fig/a.eps'], (f) => draft[f as 'main.tex'] ?? null),
    [],
  );
});

const real = { skip: has('gs') && spawnSync('pdftotext', ['-v']).status === 0 ? false : 'Ghostscript or pdftotext is missing' };
for (const compiler of ['pdflatex', 'lualatex', 'xelatex'])
  test(`with the real Ghostscript, what an EPS picture shows is in the PDF of ${compiler}`, real, async (t) => {
    process.env.PATH = before.PATH;
    const srv = await startServer();
    stops.push(srv.stop);
    if (!srv.core.sandboxed) return t.skip('there is no sandbox here');
    const c = await signedIn(srv.base);
    const p = await paper(
      c,
      { 'main.tex': doc('\\includegraphics{fig/pic}'), 'fig/pic.eps': eps('Kestrel', '(atend)', '%%Trailer\n%%BoundingBox: 10 20 110 70\n') },
      { compiler },
    );
    const r = await p.compile();
    assert.equal(r.status, 'success', JSON.stringify([r.entries, r.output.slice(-2000)]));
    const file = path.join(await tempDir(), 'x.pdf');
    fs.writeFileSync(file, Buffer.from(await (await c.fetchRaw(`/api/projects/${p.id}/output.pdf`)).arrayBuffer()));
    assert.match(execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' }), /Kestrel/);
  });
