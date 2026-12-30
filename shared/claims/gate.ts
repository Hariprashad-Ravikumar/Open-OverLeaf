/**
 * Whether the numbers of a sentence are in a passage and belong to the quantity the sentence says.
 * This is the number gate of `gates.py` in the AI Research Auditor (MIT). It is plain code, so no text in a
 * paper can talk it out of an answer.
 */
import { clashes, Lexicon, sayConcept, type Concept, type Mention } from './lexicon.js';
import { rx } from './pattern.js';
import { check, isOk, parse, rankOf, type readUnit, type Match, type Quantity } from './quantities.js';
import { Dec } from './decimal.js';

/** Names like a09m130 or cB211.072.64. Letters and digits together, not a number with a unit. */
const IDENT = rx(String.raw`\b(?=[A-Za-z.\-]*\d)(?=[\d.\-]*[A-Za-z])[A-Za-z][A-Za-z0-9]*(?:[.\-][A-Za-z0-9]+)*\b`, 'g');
const NOT_IDENT = rx(String.raw`^(?:SU|SO|U|O|N|Nf|Q|x|L|T|b|P|Eq|Fig|Table|Ref|Sec|p|v|e|E|K|S|g|m|a|r|c|d|z|t)[\d.\-]*$|^\w\d$`);

export const identifiers = (text: string) => [...text.matchAll(IDENT)].map((m) => m[0]).filter((s) => s.length > 3 && !NOT_IDENT.test(s));

/** A text with its numbers and the quantities it names, read once. */
export interface Reading {
  text: string;
  numbers: Quantity[];
  mentions: Mention[];
  /** The known quantity each number was written next to. */
  about: (Concept | null)[];
}

const NEW_THOUGHT = rx(String.raw`[.;]\s|,\s(?:and|while|but|whereas)\b`);

/** The known quantity this number was written next to: `g_A = 1.27` or `the axial charge is 1.27`. */
function attributed(text: string, q: Quantity, mentions: Mention[], qs: Quantity[]): Concept | null {
  const near = mentions.filter((m) => m.to <= q.start).at(-1);
  if (!near) return null;
  const gap = text.slice(near.to, q.start);
  if (gap.length > 45 || qs.some((o) => near.to <= o.start && o.start < q.start) || text.slice(q.end, q.end + 120).includes('respectively')) return null;
  return NEW_THOUGHT.test(gap) ? null : near.concept;
}

const field = new Lexicon();
export function readText(text: string, unitAt?: typeof readUnit, lexicon = field): Reading {
  const numbers = parse(text, unitAt);
  const mentions = numbers.length ? lexicon.mentions(text) : [];
  return { text, numbers, mentions, about: numbers.map((q) => attributed(text, q, mentions, numbers)) };
}

export interface NumberResult extends Match {
  reason: string;
  ok: boolean;
}

const result = (m: Match, reason = ''): NumberResult => ({ ...m, reason, ok: isOk(m.verdict) && !reason });

/** Matches each number in the claim to one in the source, and makes sure they measure the same thing. */
export function checkNumbers(claimed: string | Reading, given: string | Reading, only?: (q: Quantity) => boolean): NumberResult[] {
  const claim = typeof claimed === 'string' ? readText(claimed) : claimed;
  const source = typeof given === 'string' ? readText(given) : given;
  const subjects = new Set(claim.mentions.map((m) => sayConcept(m.concept)));
  const out: NumberResult[] = [];
  claim.numbers.forEach((c, i) => {
    if (only && !only(c)) return;
    const measured = c.errors.length > 0 || !!c.unit || c.quantum.cmp(Dec.one) < 0;
    const concept = claim.about[i] ?? (subjects.size === 1 && measured ? claim.mentions[0].concept : null);
    const same: Quantity[] = [];
    const clash: Quantity[] = [];
    source.numbers.forEach((s, k) => {
      const other = source.about[k];
      (concept && other && clashes(concept, other) ? clash : same).push(s);
    });
    const [best] = check([c], same);
    if (isOk(best.verdict) || !clash.length) return void out.push(result(best));
    const [other] = check([c], clash);
    if (isOk(other.verdict) && other.source) {
      const theirs = source.about[source.numbers.indexOf(other.source)]!;
      const reason = `${c.text} is the ${sayConcept(theirs)} in the source, not the ${sayConcept(concept!)}`;
      out.push(result({ ...other, verdict: 'belongs to another quantity' }, reason));
    } else out.push(result(rankOf(other.verdict) < rankOf(best.verdict) ? other : best));
  });
  return out;
}
