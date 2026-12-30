import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTexLog } from '../server/src/logparser.js';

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
  assert.match(errors[0].hint!, /tlmgr install notapackage/);
});

test('a lone emergency stop is still reported', () => {
  const errors = parseTexLog('main.tex:9: Emergency stop.\n<*> main.tex\n');
  assert.equal(errors.length, 1);
});
