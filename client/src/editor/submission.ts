import { checkLimits } from '../../../shared/limits';
import type { FullReport } from '../../../shared/report';
import type { Finding } from '../../../shared/submit';

/** What one journal asks for. The numbers are what was typed. */
export interface Journal {
  blind: boolean;
  pages: string;
  countRefs: boolean;
  abstract: string;
}
export const ANY_JOURNAL: Journal = { blind: false, pages: '', countRefs: true, abstract: '' };

/** One result, and which part of the check it comes from. */
export interface Row extends Finding {
  area: string;
}
export interface Sorted {
  fix: Row[];
  look: Row[];
  fine: Row[];
  /** What the anonymous package takes care of. */
  handled: Row[];
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const limit = (text: string) => (/^\d{1,5}$/.test(text.trim()) && Number(text) > 0 ? Number(text) : undefined);

/** Puts everything the check found in the order in which someone works through it. */
export function sortReport(report: FullReport, journal: Journal): Sorted {
  const limits = checkLimits(report.measures, { pages: limit(journal.pages), countRefs: journal.countRefs, abstract: limit(journal.abstract) });
  const all: Row[] = (
    [
      ['Limits', limits],
      ['Names', journal.blind ? report.blind.findings : []],
      ['Source', report.arxiv],
      ['Pages', report.layout],
      ['Screen readers', report.access],
    ] as [string, Finding[]][]
  ).flatMap(([area, list]) => list.map((f) => ({ ...f, area })));
  const open = (level: Finding['level']) => all.filter((f) => f.level === level && !f.handled);
  return { fix: open('problem'), look: open('advice'), fine: open('ok'), handled: all.filter((f) => f.handled) };
}

/** The result in a line for the top of the page, and what follows from it. */
export function verdict({ fix, look }: Sorted): { title: string; text: string } {
  const also = look.length ? `${count(look.length, 'more thing is', 'more things are')} worth a look.` : '';
  if (fix.length) return { title: `${count(fix.length, 'thing')} to fix`, text: ['Fix this before you send the paper.', also].filter(Boolean).join(' ') };
  if (look.length)
    return {
      title: 'Ready to send, after a look',
      text: `Nothing here should stop the paper. ${count(look.length, 'thing is', 'things are')} worth a look.`,
    };
  return { title: 'Ready to send', text: 'Nothing was found that should stop the paper.' };
}

/** How long the paper is, in a sentence. Empty when it did not compile. */
export function lengths(m: FullReport['measures']): string {
  const parts = [
    m.pages && count(m.pages, 'page'),
    m.refs && `references from page ${m.refs.page}`,
    m.abstract !== null && `${count(m.abstract, 'word')} in the abstract`,
  ].filter(Boolean);
  return parts.length ? `Now: ${parts.join(', ')}.` : '';
}

export interface Pack {
  blind: boolean;
  comments: boolean;
  all: boolean;
}

/** What is in the package. */
export function packText(report: FullReport, { blind, comments, all }: Pack): string {
  const [used, unused] = [report.used.length, report.unused.length];
  // The portraits of the authors stay out too, so there may be fewer files than the paper uses.
  if (blind) return 'A .zip with the files that the paper uses. The authors, the thanks and the comments are taken out of it. Your project stays as it is.';
  const files = `A .zip with the ${used === 1 ? 'one file' : `${used} files`} that the paper uses`;
  const others = all && unused ? `, and ${count(unused, 'file')} that it does not use` : '';
  return `${files}${others}. ${comments ? 'Your LaTeX comments are still in it.' : 'Your LaTeX comments are taken out, because arXiv shows the source to everyone.'}`;
}

export function packUrl(projectId: string, { blind, comments, all }: Pack): string {
  const query = blind ? 'blind=1' : [comments && 'comments=1', all && 'all=1'].filter(Boolean).join('&');
  return `/api/projects/${projectId}/submission.zip${query && `?${query}`}`;
}
