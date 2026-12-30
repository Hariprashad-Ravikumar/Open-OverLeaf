import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markLoads, parseTexLog } from '../shared/logparser.js';

test('one missing package is one error, not three', () => {
  const log = [
    "main.tex:3: LaTeX Error: File `notapackage.sty' not found.",
    '',
    'Type X to quit or <RETURN> to proceed,',
    'l.3 \\begin{document}',
    '                    ^^M',
    'main.tex:3: Emergency stop.',
    '<read *>',
    'l.3 \\begin{document}',
    'main.tex:3:  ==> Fatal error occurred, no output PDF file produced!',
  ].join('\n');
  const errors = parseTexLog(log).filter((e) => e.severity === 'error');
  assert.deepEqual(
    errors.map((e) => e.message),
    ["LaTeX Error: File `notapackage.sty' not found."],
  );
  assert.match(errors[0].hint!, /notapackage\.sty\. Upload it/);
});

test('a lone emergency stop is still reported', () => {
  const errors = parseTexLog('main.tex:9: Emergency stop.\n<*> main.tex\n');
  assert.equal(errors.length, 1);
});

test('a broken picture is named, and labels that TeX never got to are not', () => {
  const log = [
    '(./main.tex',
    'No file main.aux.',
    "LaTeX Warning: Reference `a' on page 1 undefined on input line 2.",
    '',
    '!pdfTeX error: pdflatex (file ./figures/a.png): reading image file failed',
    ' ==> Fatal error occurred, no output PDF file produced!',
  ].join('\n');
  const list = parseTexLog(log);
  assert.deepEqual(
    list.map((e) => [e.severity, e.message, e.file]),
    [['error', 'figures/a.png: reading image file failed', 'main.tex']],
  );
  assert.match(list[0].hint!, /damaged/);
});

test('a package that is missing is marked where it is loaded', () => {
  const text =
    '\\documentclass{article}\n% \\usepackage{nope}\n\\usepackage[a=b,\n  c]{amsmath,\n  nope , tikz}\n\\usepackage{nopenope}\n\\begin{document}\n\\usepackage{nope}\n';
  const error = (name: string, line: number | null) => ({
    severity: 'error' as const,
    message: `LaTeX Error: File \`${name}' not found.`,
    file: 'main.tex',
    line,
    context: '',
  });
  const at = (name: string, line: number | null = 7) => markLoads([error(name, line)], (f) => (f === 'main.tex' ? text : null))[0].line;
  assert.equal(at('nope.sty'), 5);
  assert.equal(at('nope.sty', null), 8);
  assert.equal(at('nopenope.sty'), 6);
  assert.equal(at('article.cls'), 1);
  assert.equal(at('deeper.sty'), 7, 'another package asked for it');
  assert.equal(at('chapter.tex'), 7);
  assert.equal(markLoads([error('nope.sty', 3)], () => null)[0].line, 3);
});
