/** Endings and beginnings that papers put on good words, for words that no dictionary has. */

/** With one of these in front, a word that is known is still a word. */
const PREFIX =
  /^(non|sub|multi|anti|quasi|pseudo|semi|micro|nano|pico|super|hyper|inter|intra|bio|geo|electro|thermo|photo|magneto|hydro|spectro|poly|mono|ultra|meta|neuro|cardio|immuno|socio|agro|eco|chemo|phyto|cyto|histo|patho|physio|psycho|phospho|radio|angio|gastro|endo|exo|peri|trans|retro|auto|hetero|homo|iso|macro|mega|tri|tetra|hexa|hypo|infra|onco|oligo|phylo|paleo|palaeo|counter|over|under|cross|aero|astro|helio|litho|myco|seismo|visco|video|tele|bi|para|extra|proto|cryo|gyro|ferro|opto|acousto|piezo|pyro|sono|xeno|zoo|cyber|milli)(\p{Ll}{5,})$/u;
/** Many misspelled words start with one of these as well, so the rest has to be longer. */
const SHORT_PREFIX = /^(un|re|co|de|dis|mis|pre|post|out|in|up|down|back|fore)(\p{Ll}{6,})$/u;
/** The second halves of words that papers write in one piece, like "lengthscale" and "timestep". */
const HALVES =
  /^(\p{Ll}{3,})(scales?|steps?|sizes?|speeds?|points?|planes?|lines?|waves?|sets?|maps?|fields?|vectors?|space|lengths?|layers?|trees?|graphs?|blocks?|streams?|flows?|ratios?|levels?|frames?|paths?|nodes?|bands?|widths?|shifts?|like|wise|free|fold|beams?|plots?|grids?|codes?|files?|surfaces?|bases?)$/u;
/** Nobody writes "choosed". */
const IRREGULAR = /(?:choose|drive|write|give|take|make|shake|leave|lose|rise|freeze|ride|hide|bite|slide|strike|come|see|wake|break)$/;
const NOT_HALF =
  /^(?:every|some|any|other|each|the|this|that|all|under|over|high|low|long|short|large|small|real|more|less|same|for|and|not|with|one|two|new|old)$/;

/**
 * Words that `word` could be made from. When one of them is known, `word` is a word too: "notational" comes from
 * "notation". Endings that people often get wrong, as in "noticable" and "definately", are left out.
 * With "+", both of two words have to be known. `close` says that another word is only one letter away: then "recuring"
 * is no "curing" with "re" in front.
 */
export function baseForms(word: string, close = false): string[] {
  const out: string[] = [];
  const add = (...w: string[]) => out.push(...w.filter((x) => x.length > 3));
  const prefix = PREFIX.exec(word) ?? (close ? null : SHORT_PREFIX.exec(word));
  if (prefix) add(prefix[2]);
  if (/[^sui]s$/.test(word) && !/(?:[^aeiou]y|sh|ch|x|z|ed|cause|those|these|this|series|sheep)s$/.test(word)) {
    if (/ies$/.test(word)) add(`${word.slice(0, -3)}y`);
    else if (/(?:s|x|z|ch|sh)es$/.test(word)) add(word.slice(0, -2), word.slice(0, -1));
    else add(word.slice(0, -1));
  }
  const cut = (end: string) => (word.endsWith(end) && word.length > end.length + 3 ? word.slice(0, -end.length) : '');
  let w = cut('ness');
  if (w) add(w.endsWith('i') ? `${w.slice(0, -1)}y` : w);
  w = cut('ly');
  if (/(?:al|ive|ar|ous|ful|less|ed)$/.test(w)) add(w);
  if (/ably$/.test(word)) add(`${word.slice(0, -1)}e`);
  w = cut('ability') || cut('abilities') || cut('able');
  if (w) {
    if (!word.endsWith('able')) add(`${w}able`);
    if (w.length > 4 && !/(?:c|g|y|e)$/.test(w)) add(w, `${w}e`);
  }
  if (/ional$/.test(word)) add(word.slice(0, -2));
  if (/i[sz]ers?$/.test(word)) add(word.replace(/rs?$/, ''));
  if (/i[sz]ations?$/.test(word)) add(word.replace(/ations?$/, 'e'));
  if (/i[sz](?:ed|es|ing)$/.test(word)) add(word.replace(/(?:ed|es|ing)$/, 'e'));
  // "Differenced" and "differencing". When another word is one letter away, a letter may be missing: "refered".
  if (/(?:ed|ing)$/.test(word) && !close) {
    const verb = word.endsWith('ed') ? word.slice(0, -1) : `${word.slice(0, -3)}e`;
    if (!IRREGULAR.test(verb)) add(verb);
  }
  const halves = HALVES.exec(word);
  if (halves && word.length > 7 && !NOT_HALF.test(halves[1])) out.push(`${halves[1]}+${halves[2]}`);
  return [...new Set(out)];
}
/** First halves of words with a hyphen that are no words on their own, as in "socio-technical". */
export const FIRST_HALF =
  /^(?:\p{L}{2,}o|mis|multi|non|pre|post|sub|semi|anti|quasi|inter|intra|hyper|super|ultra|meta|poly|un|re|co|de|bi|tri|di|uni|infra|trans|peri|supra|sur|exa|peta|tera|giga|mega|hemi|demi|omni|vis|laissez|bona|ad|de|ex|extra|contra|equi|ambi|circum|epi|para|iso|mid|counter)$/iu;
