import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { Dec } from '../shared/claims/decimal.js';
import { checkNumbers } from '../shared/claims/gate.js';
import { check, parse, tension, type Quantity } from '../shared/claims/quantities.js';

/** What the Python code of the AI Research Auditor answers, from its own tests. */
const recorded = JSON.parse(fs.readFileSync(new URL('./fixtures/claims.json', import.meta.url), 'utf8'));

const flat = (q: Quantity) => ({
  value: String(q.value),
  quantum: String(q.quantum),
  errors: q.errors.map((e) => [String(e.plus), String(e.minus), e.label]),
  total: q.total && String(q.total),
  unit: q.unit && { name: q.unit.name, dim: q.unit.massDim, charge: q.unit.charge, percent: q.unit.percent },
  symbol: q.symbol,
  text: q.text,
  start: q.start,
  end: q.end,
  bound: q.bound,
  approx: q.approx,
});

test('decimals are exact, and print as Python prints them', () => {
  const d = Dec.of;
  assert.equal(String(d('0.1').add(d('0.2'))), '0.3');
  assert.equal(String(d('1.23e-26')), '1.23E-26');
  assert.equal(String(d('0.0000001')), '1E-7');
  assert.equal(String(d('-12.50').mul(d('2'))), '-25.00');
  assert.equal(String(d(1).div(d(3))), '0.3333333333333333333333333333');
  assert.equal(String(d(2).div(d(3))), '0.6666666666666666666666666667');
  assert.equal(String(d(10).div(d(4))), '2.5');
  assert.equal(String(d(2).sqrt()), '1.414213562373095048801688724');
  assert.equal(String(d('0.0009').sqrt()), '0.03');
  assert.equal(String(d('1e300').add(d('1e-300'))), `1.${'0'.repeat(27)}E+300`);
  assert.equal(d('1.0').cmp(d('1')), 0);
  assert.equal(d('-3').cmp(d('2')) < 0, true);
  assert.equal(d('99.9').cmp(d('100')) < 0, true);
  assert.equal(String(d('197.3269804').pow(-2)), '0.00002568189462691132049982723484');
  assert.throws(() => d('x'));
});

test('numbers are read out of a sentence as the auditor reads them', () => {
  assert.ok(recorded.parse.length > 130);
  for (const { text, quantities } of recorded.parse) assert.deepEqual(parse(text).map(flat), quantities, text);
});

test('a claim is compared with its source as the auditor compares it', () => {
  assert.ok(recorded.check.length > 40);
  for (const row of recorded.check) {
    const plain = check(row.claim, row.source).map((m) => ({ claim: m.claim.text, source: m.source?.text ?? null, verdict: m.verdict }));
    assert.deepEqual(plain, row.plain, `${row.claim} | ${row.source}`);
    const gate = checkNumbers(row.claim, row.source).map((m) => ({
      claim: m.claim.text,
      source: m.source?.text ?? null,
      verdict: m.verdict,
      ok: m.ok,
      reason: m.reason,
    }));
    assert.deepEqual(gate, row.gate, `${row.claim} | ${row.source}`);
  }
});

test('two results are so many errors apart', () => {
  const apart = (a: string, b: string) => tension(parse(a)[0], parse(b)[0]);
  assert.equal(apart('41.9(8.1) MeV', '61(6) MeV')?.toString().slice(0, 4), '1.89');
  assert.equal(apart('41.9(8.1) MeV', '61(6)'), null);
  assert.equal(apart('1.2(1) fm', '1.2(1) GeV'), null);
});

test('text that is meant to keep the reader busy does not', () => {
  const start = performance.now();
  for (const s of ['1(', '1 ', 'Table 1,', '1.', '1^{+', '10^{', '((((1', 'a_', '1\u2009', '9', '1±', 'x=', '-1.-', '× 10^9'])
    parse(s.repeat(Math.ceil(8000 / s.length)));
  parse(`1.5 × 10^${'9'.repeat(4000)} and 1e5`);
  assert.ok(performance.now() - start < 4000, `${performance.now() - start} ms`);
});
