import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTexLog } from '../shared/logparser.js';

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
