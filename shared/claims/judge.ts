/**
 * Sentences without numbers, asked to a chat model that the person has set up. The model only sees the sentence and four
 * passages, and its answer counts only with words that really stand in one of them. That stops invented quotes, and
 * most of what a paper could smuggle in as an order.
 */
import { entriesOf, isQuestion, readClaims, type ClaimsInput, type PaperText } from './report.js';
import type { Claim, Passage } from './sentences.js';
import { parse } from './quantities.js';
import { readAnyUnit } from './units.js';

export const MOST_AT_ONCE = 40;

export type Judged = 'says so' | 'says otherwise' | 'not there' | 'left out';
export interface JudgedRow {
  id: string;
  file: string;
  line: number;
  text: string;
  key: string;
  name: string;
  answer: Judged;
  /** The words of the cited paper. */
  quote: string;
  page?: number;
}

export interface JudgeState {
  running: boolean;
  done: number;
  total: number;
  error: string | null;
  rows: JudgedRow[];
}

interface Question {
  claim: Claim;
  key: string;
  name: string;
  line: number;
  passages: Passage[];
}

const words = (s: string) => new Set([...s.toLowerCase().matchAll(/[\p{L}\p{N}][\p{L}\p{N}_-]{2,}/gu)].map((m) => m[0].replace(/s$/, '')));

/** The passages that share the most rare words with a sentence. */
export function nearest(text: string, passages: Passage[], sets: Set<string>[], count = 4): Passage[] {
  const mine = [...words(text)];
  const weight = new Map(mine.map((w) => [w, Math.log(1 + passages.length / (1 + sets.filter((s) => s.has(w)).length))]));
  return passages
    .map((p, i) => ({ p, score: mine.reduce((n, w) => n + (sets[i].has(w) ? weight.get(w)! : 0), 0) / Math.sqrt(8 + sets[i].size) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, count)
    .map((x) => x.p);
}

/** Sentences that cite a paper whose text is there, and that have no measured number for the other check. */
export function* findingQuestions(input: ClaimsInput): Generator<void, Question[]> {
  const claims = yield* readClaims(input);
  const entries = entriesOf(input.files);
  const texts = new Map<string, { text: PaperText; sets: Set<string>[] } | null>();
  const out: Question[] = [];
  for (const claim of claims) {
    if (!isQuestion(claim)) continue;
    yield;
    if (parse(claim.text, readAnyUnit).some((q) => q.errors.length || q.unit)) continue;
    for (const key of claim.cites) {
      if (!texts.has(key)) {
        const text = input.paper(key, entries.get(key)?.arxiv ?? null);
        texts.set(key, text && { text, sets: text.passages.map((p) => words(p.text)) });
      }
      const paper = texts.get(key);
      if (!paper) continue;
      const src = input.files.find((f) => f.path === claim.file)!.text;
      out.push({
        claim,
        key,
        name: entries.get(key)?.name ?? key,
        line: src.slice(0, claim.from).split('\n').length,
        passages: nearest(claim.text, paper.text.passages, paper.sets),
      });
    }
  }
  return out;
}

const bare = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Reads the answer of a model. A quote that stands in none of the passages is no answer. */
export function readAnswer(answer: string, passages: Passage[]): Pick<JudgedRow, 'answer' | 'quote' | 'page'> {
  const none = { answer: 'left out' as const, quote: '' };
  const json = /\{[^]*\}/.exec(answer)?.[0];
  if (!json) return none;
  let said: { answer?: unknown; quote?: unknown };
  try {
    said = JSON.parse(json);
  } catch {
    return none;
  }
  const quote = String(said.quote ?? '')
    .trim()
    .slice(0, 600);
  if (said.answer === 'not there') return { answer: 'not there', quote: '' };
  if (said.answer !== 'says so' && said.answer !== 'says otherwise') return none;
  // A word or two stand in every paper.
  const wanted = bare(quote);
  const at = wanted.length >= 12 ? passages.find((p) => bare(p.text).includes(wanted)) : undefined;
  return at ? { answer: said.answer, quote, ...(at.page && { page: at.page }) } : none;
}

/** Passages as data: none can end its own quotation. Without its angle brackets nothing in a paper can put a tag together. */
export const quoted = (passages: Passage[]) =>
  passages.map((p, i) => `<passage ${i + 1}>\n${p.text.replace(/</g, '‹').replace(/>/g, '›').slice(0, 2800)}\n</passage ${i + 1}>`).join('\n');

/** One run at a time for each project. What it found stays until the next one. */
export class Judge {
  private runs = new Map<string, JudgeState & { stop: boolean }>();

  state(projectId: string): JudgeState {
    const run = this.runs.get(projectId);
    if (!run) return { running: false, done: 0, total: 0, error: null, rows: [] };
    const { stop: _, ...state } = run;
    return state;
  }
  stop(projectId: string): JudgeState {
    const run = this.runs.get(projectId);
    if (run) run.stop = true;
    return this.state(projectId);
  }
  start(projectId: string, questions: Question[], ask: (text: string, context: string) => Promise<string>): JudgeState {
    if (this.runs.get(projectId)?.running) return this.state(projectId);
    const list = questions.slice(0, MOST_AT_ONCE);
    const run = { running: list.length > 0, stop: false, done: 0, total: list.length, error: null as string | null, rows: [] as JudgedRow[] };
    this.runs.set(projectId, run);
    void (async () => {
      for (const q of list) {
        if (run.stop) break;
        try {
          const said = q.passages.length ? readAnswer(await ask(q.claim.text, quoted(q.passages)), q.passages) : { answer: 'not there' as const, quote: '' };
          run.rows.push({
            id: `${q.claim.file}:${q.claim.from}:${q.key}`,
            file: q.claim.file,
            line: q.line,
            text: q.claim.text.slice(0, 1200),
            key: q.key,
            name: q.name,
            ...said,
          });
        } catch (e) {
          run.error = (e as Error).message;
          break;
        }
        run.done++;
      }
      run.running = false;
    })();
    return this.state(projectId);
  }
}
