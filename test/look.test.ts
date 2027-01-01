/** The colors that docs/design.md asks for: text at 4.5 to 1, and edges that carry meaning at 3 to 1. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { colorFor } from '../server/src/colors.js';

const css = fs.readFileSync('client/src/styles/tokens.css', 'utf8');
const [light, dark] = css.split("[data-theme='dark']");
type Rgb = [number, number, number];
const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
/** A color of a theme. One that is see-through is laid on `under`. */
function color(theme: string, name: string, under?: Rgb): Rgb {
  const value = new RegExp(`--${name}: ([^;]+);`).exec(theme)![1];
  if (value.startsWith('#')) return hex(value);
  const [r, g, b, a] = value.match(/[\d.]+/g)!.map(Number);
  return [r, g, b].map((x, i) => x * a + under![i] * (1 - a)) as Rgb;
}
const channel = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const lum = (c: Rgb) => 0.2126 * channel(c[0]) + 0.7152 * channel(c[1]) + 0.0722 * channel(c[2]);
const contrast = (a: Rgb, b: Rgb) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

for (const [name, theme] of [
  ['light', light],
  ['dark', dark],
]) {
  test(`the ${name} theme can be read`, () => {
    const c = (n: string, under?: string) => color(theme, n, under ? color(theme, under) : undefined);
    const enough = (what: string, a: Rgb, b: Rgb, least: number) => {
      const has = contrast(a, b);
      assert.ok(has >= least, `${what}: ${has.toFixed(2)}, and ${least} is needed`);
    };
    for (const sheet of ['canvas', 'surface', 'surface-2']) {
      enough(`field-line on ${sheet}`, c('field-line'), c(sheet), 3);
      for (const ink of ['ink', 'ink-2', 'ink-3']) enough(`${ink} on ${sheet}`, c(ink), c(sheet), 4.5);
    }
    // On the line that the cursor is in as well.
    for (const mark of ['prose-wrong', 'prose-better'])
      for (const under of ['surface', 'editor-active']) enough(`${mark} on ${under}`, c(mark), c(under, 'surface'), 3);
    // On the desk, also where two pools of color overlap.
    const pool = (n: string, under: Rgb) => color(theme, n, under);
    const pooled = pool('glow-warm', pool('glow-cool', c('canvas')));
    for (const ink of ['ink', 'ink-2', 'ink-3']) {
      enough(`${ink} on the desk's pools`, c(ink), pooled, 4.5);
      enough(`${ink} under the lamp`, c(ink), pool('glow-lamp', c('canvas')), 4.5);
    }
    enough('field-line on the desk', c('field-line'), pooled, 3);
    enough('ink-3 on something pressed', c('ink-3'), c('pressed', 'canvas'), 4.5);
    for (const ink of ['cm-comment', 'cm-command', 'cm-string', 'cm-atom', 'cm-env', 'ink'])
      for (const under of ['search-match', 'comment-bg', 'editor-selection']) enough(`${ink} on ${under}`, c(ink), c(under, 'surface'), 4.5);
  });
}

test('white letters can be read on the color of every person', () => {
  const all = new Set(Array.from({ length: 200 }, (_, i) => colorFor(`person ${i}`)));
  assert.equal(all.size, 10);
  for (const c of all) assert.ok(contrast(hex(c), [255, 255, 255]) >= 4.5, c);
});
