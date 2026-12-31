/**
 * Which dashes are a minus. In `1.25 – 4.75 GeV` the dash makes a range, and in `the mass – 4.75 GeV – is` it is a
 * dash. The auditor reads both as a sign, and then a paper would seem to contradict itself.
 */
import { rx } from './pattern.js';

const DASH = rx(String.raw`[-−–](?=\s*(?:\d|\.\d))`, 'g');
/** A sign can follow these, whatever stands between them. */
const BEFORE_SIGN = /[=≈≃~≡<>≤≥≲≳±∓×·*([{|,;:/^_→∈+]$/;
/** What ends with a long dash is mostly the start of an aside: "(– 4.75 GeV in total)". */
const BEFORE_LONG = /[=≈≃~≡<>≤≥≲≳±∓×·*/^_→∈+]$/;
/** The end of a number, with its error and its unit. */
const AFTER_NUMBER = rx(
  String.raw`(?:\d|\d[)\]}]+)(?:\s?[%°′″'"]|\s?[\p{L}µ°Å%][\p{L}\p{N}µ°/·⁻¹²³⁴⊙_]{0,11}(?:\^\{?[-−]?\d\}?)?(?:[ /·][\p{L}µ]{1,4}(?:\^\{?[-−]?\d\}?)?)?)?$`,
);
/** Stands in for a dash that is no sign. Papers don't use it, and it is never shown. */
const NO_SIGN = '\u2012';

/** In `5 × 100 mL` the hundred is no power of ten. */
const TIMES_HUNDRED = /[×x*·](?=\s*10\d)/g;

/** The text with every dash replaced that stands before a number and is no minus. Every place in it stays the same. */
export function settleDashes(written: string): string {
  const text = written.replace(TIMES_HUNDRED, NO_SIGN);
  return text.replace(DASH, (dash, at: number) => {
    const before = text.slice(Math.max(0, at - 40), at);
    const near = before.trimEnd();
    const apart = near.length < before.length;
    const spaced = /\s/.test(text[at + 1]);
    if (dash === '–' && spaced && !BEFORE_LONG.test(near)) return NO_SIGN;
    if (!near || BEFORE_SIGN.test(near)) return dash;
    // 10%–20%. Beside a letter or a digit nothing takes it for a sign anyway.
    if (!apart) return /[%°′″'"’”]$/.test(near) ? NO_SIGN : dash;
    // "is −4.75" has a minus, and so has a column of numbers: "0.12 −0.45".
    if (!spaced) return dash === '–' && AFTER_NUMBER.test(near) ? NO_SIGN : dash;
    // Nobody types the sign for minus to set words apart, but between two numbers it makes a range.
    return dash === '−' && !AFTER_NUMBER.test(near) ? dash : NO_SIGN;
  });
}
