import type { WordGoal } from './words.js';

/** Someone in a project, as the projects page shows them. */
export interface DeskPerson {
  id: string;
  name: string;
  color: string;
}

export interface LastCompile {
  state: 'success' | 'failure' | 'timeout' | 'error';
  errors: number;
  at: number;
}

/** One line of GET /api/projects. The numbers were stored when somebody compiled, wrote or decided something. */
export interface DeskPaper {
  id: string;
  name: string;
  role: 'owner' | 'editor' | 'reviewer' | 'viewer';
  owner: string;
  updatedAt: number;
  createdAt: number;
  trashed: boolean;
  /** Out of the main list, for this person only. */
  archived: boolean;
  remote: string | null;
  /** When the picture of the first page was made, or null without one. */
  thumb: number | null;
  tags: string[];
  pages: number | null;
  words: number | null;
  wordGoal: WordGoal | null;
  /** Null until the first compile. */
  compile: LastCompile | null;
  /** Suggestions that wait for a decision, and remarks nobody has marked as done. */
  suggestions: number;
  remarks: number;
  /** When this person last had it open. */
  visitedAt: number | null;
  /** When this person last said that they have read it. */
  finishedAt?: number | null;
  /** How many people have it open, and who they are, without the person who asks. */
  online: number;
  here: DeskPerson[];
  /** The other people in it, the owner first. A long list is cut, and `others` is how many there are. */
  people: DeskPerson[];
  others: number;
}

/** Most people named on one line. */
export const MOST_PEOPLE = 6;

/** File names for things that may be called the same, each with the ending. */
export function distinctNames(names: string[], ending: string): string[] {
  const taken = new Set<string>();
  return names.map((name) => {
    let next = name;
    for (let n = 2; taken.has(next.toLowerCase()); n++) next = `${name} ${n}`;
    taken.add(next.toLowerCase());
    return `${next}${ending}`;
  });
}
