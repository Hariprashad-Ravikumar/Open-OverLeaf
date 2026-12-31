/**
 * Short made-up papers with mistakes that are planted one at a time. Twelve were written by readers who looked for faults
 * in Claims, and four in the plain way that it reads for sure, with harmless changes too. The README has these figures.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { checkOwn, claimsOf, type Found } from '../shared/claims/own.js';

/** What to change, into what, and how many times it stands before that. */
type Change = [from: string, to: string, skip: number];
const papers: { name: string; by: 'review' | 'plain'; src: string; wrong: Change[]; same: Change[] }[] = JSON.parse(
  fs.readFileSync(new URL('./fixtures/claims-papers.json', import.meta.url), 'utf8'),
);
const check = (src: string) => checkOwn(claimsOf([{ path: 'main.tex', src }]));
const loud = (list: Found[]) => list.filter((f) => f.level !== 'fine');
function changed(src: string, [from, to, skip]: Change): string {
  const parts = src.split(from);
  assert.ok(parts.length > skip + 1, from);
  return `${parts.slice(0, skip + 1).join(from)}${to}${parts.slice(skip + 1).join(from)}`;
}

for (const [by, most] of [
  ['review', 0.6],
  ['plain', 0.3],
] as const)
  test(`planted mistakes are shown, and nothing harmless is called a difference: ${by}`, (t) => {
    const n = { numbers: 0, listed: 0, wrong: 0, shown: 0, asDifference: 0, same: 0, sameListed: 0 };
    for (const p of papers.filter((x) => x.by === by)) {
      const before = check(p.src);
      assert.ok(!before.some((f) => f.level === 'differs'), p.name);
      n.numbers += before.length;
      n.listed += loud(before).length;
      const known = new Set(loud(before).map((f) => f.message));
      const fresh = (list: Found[]) => loud(list).filter((f) => !known.has(f.message));
      for (const c of p.wrong) {
        const found = fresh(check(changed(p.src, c)));
        n.wrong++;
        if (found.length) n.shown++;
        if (found.some((f) => f.level === 'differs')) n.asDifference++;
      }
      for (const c of p.same) {
        const list = check(changed(p.src, c));
        assert.ok(!list.some((f) => f.level === 'differs'), `${p.name}: ${c[0]} -> ${c[1]}: ${loud(list).map((f) => f.message)}`);
        n.same++;
        if (fresh(list).length) n.sameListed++;
      }
    }
    t.diagnostic(JSON.stringify(n));
    assert.ok(n.wrong > 25 && n.shown >= 0.95 * n.wrong, JSON.stringify(n));
    assert.ok(n.listed <= most * n.numbers, JSON.stringify(n));
  });
