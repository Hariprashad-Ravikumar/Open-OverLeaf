import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { check, settled, type Known } from '../client/src/editor/checks.js';
import { change } from '../shared/latex.js';
import { symbolsOf } from '../shared/project.js';

const none: Known = { labels: null, cites: null };
const said = (src: string, known = none) => check(src, known).map((p) => `${src.slice(p.from, p.to)}: ${p.message}`);
const fixed = (src: string, known = none) => {
  const p = check(src, known).find((x) => x.fix)!;
  return [p.fix!.label, change(src, p.fix!.changes)];
};

test('what is not closed is named where it opens', () => {
  assert.deepEqual(said('\\begin{align} a \\end{align}'), []);
  assert.deepEqual(said('\\begin{align} a'), ['\\begin{align}: \\begin{align} has no \\end{align}.']);
  assert.deepEqual(said('a \\end{align}'), ['\\end{align}: \\end{align} has no \\begin{align} before it.']);
  assert.deepEqual(said('\\textbf{a'), ['{: This { is never closed.']);
  assert.deepEqual(said('a } b'), ['}: There is no { for this }.']);
  assert.deepEqual(said('It is $x + 1.\n\nNext $y$ here.'), ['$: This $ has no partner in its paragraph.']);
  assert.deepEqual(said('\\[ x '), ['\\[: This \\[ is never closed with \\].']);
  assert.deepEqual(said('x \\]'), ['\\]: There is no \\[ for this \\].']);
  assert.deepEqual(said('$\\left( x$'), ['\\left: This \\left has no \\right.']);
  assert.deepEqual(said('$x \\right)$'), ['\\right: This \\right has no \\left before it.']);
});

test('a fix is offered where it is plain', () => {
  assert.deepEqual(fixed('\\begin{align} a \\end{algin}'), ['Change to \\end{align}', '\\begin{align} a \\end{align}']);
  assert.deepEqual(fixed('a } b'), ['Delete it', 'a  b']);
  assert.deepEqual(fixed('$\\left( x$ and'), ['Add \\right.', '$\\left( x\\right.$ and']);
  const known: Known = { labels: ['sec:intro', 'eq:one'], cites: ['knuth1984'] };
  assert.deepEqual(fixed('\\ref{sec:intor}', known), ['Change to sec:intro', '\\ref{sec:intro}']);
  assert.deepEqual(said('\\cite{knuth1984,nobody}', known), ['nobody: No reference has the key nobody.']);
  assert.equal(check('\\cite{nobody}', known)[0].fix, undefined);
});

test('text that is right gets no remarks', () => {
  const known: Known = { labels: ['a'], cites: ['b'] };
  for (const ok of [
    'It costs \\$5 and 5\\% of \\{x\\}. % { $ \\begin{x}',
    '\\begin{verbatim}\n$ { \\begin{x} \\ref{z}\n\\end{verbatim}',
    '\\verb|{$| and \\verb*+}+ and \\url{http://a.b/{x_$}} \\lstinline!{!',
    '\\newcommand{\\be}{\\begin{equation}}\\newcommand\\ee{\\end{equation}}\\be x \\ee',
    '\\def\\x#1{\\ref{#1} $} \\newenvironment{my}[1][a]{\\begin{center}}{\\end{center}}',
    '\\newcolumntype{C}{>{$}c<{$}}\\begin{tabular}{>{$}l<{$} | c}x & \\multicolumn{1}{>{$}c}{y}\\end{tabular}',
    '$\\left\\{ x \\right.$ and $\\left. y \\right|_{0}$ and $a \\leftarrow b \\rightarrow c$',
    '\\[ x = \\begin{cases} 1 & \\text{for $y$} \\\\[2pt] 2 \\end{cases} \\]',
    '$$ a $$ and $a$$b$ and \\(c\\)',
    '\\begin{tikzpicture}\\draw ($(A)!0.5!(B)$) -- (C);\\end{tikzpicture}',
    '\\ref{a} \\cite{b} \\nocite{*} \\ref{#1} \\cref{a,a} \\citep[see][]{b} \\ref{A}',
    '\\iffalse { $ \\fi text',
    '\\makeatletter\\def\\@x{\\left(}\\makeatother',
    '\\begin{document}\nx\n\\end{document} { $ left over',
    '\\"{o} \\\'{e} \\`{a} \\& \\#',
    'One {\\bf paragraph\n\nand another}.',
    '\\ifthenelse{\\equal{a}{b}}{}{\\end{document}} {\\iffalse} x \\end{document}',
    '\\lstnewenvironment{code}{}{}\\begin{code}\n{ $ \\begin{x}\n\\end{code} \\begin{code}{\\end{code}',
    '% no-check\n{ $ \\ref{z}',
  ])
    assert.deepEqual(said(ok, known), [], ok);
});

test('the line being typed is left in peace, and so is what was only just opened', () => {
  const doc = 'One } here\n\\begin{align}\n  a\n\nmore\n' + 'x\n'.repeat(20) + 'end';
  const all = check(doc, none);
  assert.equal(all.length, 2);
  assert.deepEqual(
    settled(all, doc, 3).map((p) => p.message),
    ['\\begin{align} has no \\end{align}.'],
  );
  assert.equal(settled(all, doc, doc.indexOf('more')).length, 1);
  assert.equal(settled(all, doc, doc.length).length, 2);
  assert.equal(settled(all, doc, null).length, 2);
});

test('there are no false alarms in the templates', () => {
  const root = path.resolve('templates');
  let seen = 0;
  for (const t of fs.readdirSync(root)) {
    const files = (fs.readdirSync(path.join(root, t), { recursive: true }) as string[]).filter((f) => /\.(tex|bib)$/.test(f));
    const read = (f: string) => fs.readFileSync(path.join(root, t, f), 'utf8');
    const s = symbolsOf(
      files.map((f) => ({ path: f, size: 1 })),
      read,
    );
    const known = { labels: s.labels.map((l) => l.name), cites: s.cites.map((c) => c.key) };
    for (const f of files.filter((x) => x.endsWith('.tex'))) {
      assert.deepEqual(said(read(f), known), [], `${t}/${f}`);
      seen++;
    }
  }
  assert.ok(seen >= 10);
});

test('a long broken file is done quickly', () => {
  for (const unit of ['{', '$x ', '\\begin{a}', '\\left(', '\\ref{x', '\\newcommand{\\a}{', '\\end{a}', '\\makeatletter ', 'a\n\n$']) {
    const src = unit.repeat(200_000 / unit.length);
    const t = Date.now();
    check(src, { labels: ['a'], cites: ['b'] });
    assert.ok(Date.now() - t < 1500, `${unit} took ${Date.now() - t} ms`);
  }
});
