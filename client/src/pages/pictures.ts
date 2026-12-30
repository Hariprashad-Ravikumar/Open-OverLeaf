import type { DeskPaper } from '../../../shared/desk';
import { drawPicture } from '../firstpage';

/** Papers whose picture was tried in this visit. A PDF that can't be drawn once can't be drawn the next time either. */
const tried = new Set<string>();
/** A page full of them. The rest get theirs when they are opened or on the next visit. */
const MOST = 12;
let busy = false;

/** Papers that have a PDF and no picture of it yet: made by a copy, an upload or an older version. */
export const lacking = (papers: DeskPaper[]) =>
  papers.filter((p) => !p.thumb && p.pages && !p.trashed && (p.role === 'owner' || p.role === 'editor') && !tried.has(p.id));

/** Draws missing pictures one after another, and calls back after each. */
export async function drawMissing(papers: DeskPaper[], onDrawn: () => void): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    for (const p of lacking(papers).slice(0, MOST)) {
      tried.add(p.id);
      if (await drawPicture(p.id).catch(() => false)) onDrawn();
    }
  } finally {
    busy = false;
  }
}
