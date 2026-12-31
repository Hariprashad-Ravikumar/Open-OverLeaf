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
/** The sentence goes on with a number behind these: "2.31 mV and –4.75 mV", "the shift is – 4.75 mV". */
const LINK =
  /(?:^|[^\p{L}])(?:is|are|was|were|be|been|and|or|to|of|at|by|from|than|about|with|between|gives?|gave|yields?|equals?|reach(?:es|ed)?|becomes?|has|have|shows?|finds?|found|get|gets|obtain|obtained|measured?|report|only|roughly|around|nearly|approximately|but|not|for|as|till|until|versus|vs\.?)$/iu;
/** Letters that may be a unit, and that nobody reads as one where they stand alone. */
const LETTER = /^\s?[fpnµμmckMGT]?[NFCHLlbMSG]$/;
/** Stands in for a dash that is no sign. Papers don't use it, and it is never shown. */
const NO_SIGN = '\u2012';

/** In `5 × 100 mL` the hundred is no power of ten. */
const TIMES_HUNDRED = /[×x*·](?=\s*10\d)/g;

type UnitAt = (text: string, pos: number) => [unit: unknown, end: number];
/** Whether a text ends with a number, or with a number and its unit. */
export function endsWithNumber(near: string, unitAt: UnitAt): boolean {
  if (/(?:\d|\d[)\]}]+)$/.test(near)) return true;
  if (/\d[)\]}]*\s?[%°′″'"’”]$/.test(near)) return true;
  let tries = 0;
  for (let i = near.length - 1; i >= 0 && tries < 8; i--) {
    if (!/[\d)\]}]/.test(near[i]) || /\d/.test(near[i + 1] ?? '') || !/\d[)\]}]*$/.test(near.slice(0, i + 1))) continue;
    tries++;
    if (LETTER.test(near.slice(i + 1)) || unitAt(near, i + 1)[1] === near.length) return true;
  }
  return false;
}

/** The text with every dash replaced that stands before a number and is no minus. Every place in it stays the same. */
export function settleDashes(written: string, unitAt: UnitAt): string {
  const text = written.replace(TIMES_HUNDRED, NO_SIGN);
  return text.replace(DASH, (dash, at: number) => {
    const before = text.slice(Math.max(0, at - 40), at);
    const near = before.trimEnd();
    const apart = near.length < before.length;
    const spaced = /\s/.test(text[at + 1]);
    if (apart && LINK.test(near)) return dash;
    if (dash === '–' && spaced && !BEFORE_LONG.test(near)) return NO_SIGN;
    if (!near || BEFORE_SIGN.test(near)) return dash;
    // 10%–20%. Beside a letter or a digit nothing takes it for a sign anyway.
    if (!apart) return /[%°′″'"’”]$/.test(near) ? NO_SIGN : dash;
    // "is −4.75" has a minus, and so has a column of numbers: "0.12 −0.45".
    if (!spaced) return dash === '–' && endsWithNumber(near, unitAt) ? NO_SIGN : dash;
    // Nobody types the sign for minus to set words apart, but between two numbers it makes a range.
    return dash === '−' && !endsWithNumber(near, unitAt) ? dash : NO_SIGN;
  });
}

/** Whether a number has a dash before it that could be a minus or something else, so that nobody is told that a sign is wrong. */
export function signIsUnclear(text: string, start: number): boolean {
  const own = /[-−–]/.test(text[start] ?? '');
  const before = text.slice(Math.max(0, start - 40), start);
  // It was not taken for a sign, or a word says it.
  if (!own) return /(?:[-−–—]\s?|(?:minus|negative)\s)$/i.test(before) && !/\d\)?\s?[-−–—]+\s?$/.test(before);
  const near = before.trimEnd();
  const spaced = /\s/.test(text[start + 1] ?? '');
  if (!near || BEFORE_SIGN.test(near)) return false;
  return LINK.test(near) ? spaced : spaced || text[start] === '–';
}

/** What the number belongs to has a minus of its own: "-ΔH = 1.24 eV", "E_a - E_b = 1.24 eV". */
export const minusBefore = (text: string, start: number) =>
  /(?:^|[\s(=,;:])[-−–]\s?[\p{L}⟨|][^=≈≃~<>≤≥;,]{0,40}[=≈≃~<>≤≥]\s?\(?$/u.test(text.slice(Math.max(0, start - 60), start));

/** A number that got smaller may be given with a minus or without: "it drops by 4.75%", "a change of −4.75%". */
const DOWN =
  /(?<!\p{L})(?:decreas|reduc|drop|fall|fell|lower|loss|los[et]|declin|shrink|shrank|below|less|magnitude|absolute|modulus|deficit|redshift|attenuat|negative|minus|opposite|weaken|slow)(?:[^.;]|\.(?=\d)){0,160}$|\|[^|]{1,30}\|\s?[=≈≃~<>≤≥]\s?$/iu;
const DOWN_BEHIND = /^[^.;,\d]{0,30}(?<!\p{L})(?:decreas|reduction|drop|lower|loss|declin|below|less|smaller|in magnitude)/iu;
export const maySayDown = (text: string, start: number, end: number) =>
  DOWN.test(text.slice(Math.max(0, start - 190), start)) || DOWN_BEHIND.test(text.slice(end, end + 50));
