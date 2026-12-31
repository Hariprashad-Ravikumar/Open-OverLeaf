import type { JudgedRow } from '../../../../shared/claims/judge';
import type { CitedState, ClaimRow, ClaimsReport, Spot } from '../../../../shared/claims/report';

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export interface FetchState {
  running: boolean;
  done: number;
  total: number;
  failed: { key: string; name: string; why: string }[];
}
export type Report = ClaimsReport & {
  fetching: FetchState | null;
  /** The address and the name of the chat model, when this person may ask one. */
  model: { host: string; name: string } | null;
};

/** What stays the same about a finding while the lines around it move. */
export const signOf = (r: ClaimRow) => [r.message, r.here.text].join('|');

export interface Sorted {
  differs: ClaimRow[];
  look: ClaimRow[];
  /** Worth a look too, but as far as they can be read both places say the same. */
  alike: ClaimRow[];
  /** What someone has seen and left as it is. */
  left: ClaimRow[];
}
export function sortRows(report: ClaimsReport, seen: string[]): Sorted {
  const all = [...report.own.rows, ...report.cited.rows];
  const known = new Set(seen);
  const open = all.filter((r) => !known.has(signOf(r)));
  return {
    differs: open.filter((r) => r.level === 'differs'),
    look: open.filter((r) => r.level === 'look' && !r.alike),
    alike: open.filter((r) => r.level === 'look' && r.alike),
    left: all.filter((r) => known.has(signOf(r))),
  };
}

/** "Clearly", because the others may agree too, and only can't be read for sure. */
const agreeing = (n: number, of: number) =>
  n ? `${n} clearly ${n === 1 ? 'agrees' : 'agree'}.` : of === 1 ? 'It is worth a look.' : 'All of them are worth a look.';

/** The result in a line, and what was compared. */
export function headline(report: ClaimsReport, { differs, look, alike, left }: Sorted): { title: string; text: string[] } {
  const { own, cited, left: out } = report;
  const title = differs.length
    ? `${count(differs.length, 'number differs', 'numbers differ')}`
    : look.length + alike.length
      ? `${count(look.length + alike.length, 'number')} to look at`
      : !own.compared && !cited.compared
        ? 'Nothing to compare yet'
        : left.length
          ? 'Nothing new'
          : 'No differences found';
  const text = [
    !report.abstract && !own.compared
      ? 'There is no abstract in this paper yet, and no conclusion with results in it.'
      : !own.compared
        ? 'There are no results with an error or a unit in the abstract yet.'
        : `${count(own.compared, 'number')} in the abstract and the conclusion compared with the rest of the paper. ${own.agree === own.compared ? (own.compared === 1 ? 'It agrees.' : 'All agree.') : agreeing(own.agree, own.compared)}`,
    report.suggestions
      ? `${count(report.suggestions, 'suggestion is', 'suggestions are')} not decided yet. The numbers here are read as if ${report.suggestions === 1 ? 'it were' : 'all of them were'} accepted.`
      : '',
    cited.compared
      ? `${count(cited.compared, 'number')} beside a citation compared with the paper that is cited. ${cited.agree === cited.compared ? (cited.compared === 1 ? 'It agrees.' : 'All agree.') : agreeing(cited.agree, cited.compared)}`
      : '',
    out.plain
      ? `${count(out.plain, 'number')} in the abstract and the conclusion ${out.plain === 1 ? 'has no error and no unit that is read here, and was' : 'have no error and no unit that is read here, and were'} not compared.`
      : '',
    out.own
      ? `${count(out.own, 'number')} beside a citation also ${out.own === 1 ? 'stands' : 'stand'} in a sentence without one. ${out.own === 1 ? 'It looks like a result' : 'They look like results'} of your own, so nothing is said about ${out.own === 1 ? 'it' : 'them'}.`
      : '',
    out.unread
      ? `${count(out.unread, 'number was', 'numbers were')} not found in the papers that are here, but another paper of the same sentence is still missing.`
      : '',
  ].filter(Boolean);
  return { title, text };
}

const PLACE: Record<Spot['where'], string> = { abstract: 'Abstract', conclusion: 'Conclusion', text: 'Text', caption: 'Caption', table: 'Table' };
export const placeOf = (s: Spot) => PLACE[s.where];

export const stateOf = (p: CitedState): string =>
  p.state === 'read' ? (p.from === 'PDF' ? 'Read from your PDF' : 'Read from arXiv') : p.state === 'can fetch' ? 'On arXiv' : 'Needs a PDF';

/** A text cut at its number, so that the number can be marked. */
export function around(text: string, number: string): [string, string, string] {
  const at = text.indexOf(number);
  return at < 0 ? [text, '', ''] : [text.slice(0, at), number, text.slice(at + number.length)];
}

export const SAYS: Record<JudgedRow['answer'], { icon: string; title: string }> = {
  'says otherwise': { icon: 'alert', title: 'The passage may say otherwise' },
  'not there': { icon: 'info', title: 'The model did not find it' },
  'left out': { icon: 'info', title: 'The model gave no passage for its answer, so it is left out' },
  'says so': { icon: 'check', title: 'The model found this passage for it' },
};
/** The ones that want a look come first. */
export const inOrder = (rows: JudgedRow[]) => {
  const rank = Object.keys(SAYS);
  return [...rows].sort((a, b) => rank.indexOf(a.answer) - rank.indexOf(b.answer));
};
