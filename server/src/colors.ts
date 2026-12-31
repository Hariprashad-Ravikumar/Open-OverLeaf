import { colorFor, COLORS } from '../../shared/colors.js';
import type { DB } from './db.js';

export { colorFor };

/**
 * The color of someone in a project. It tells two cursors in one text apart, so nobody shares one there while there
 * are colors left, and it stays as long as they are in the project.
 */
export function colorIn(db: DB, projectId: string, userId: string): string {
  const mine = db.prepare('SELECT color FROM members WHERE project_id = ? AND user_id = ?').get(projectId, userId) as { color: string | null } | undefined;
  // Someone who left, or who only asks to come in.
  if (!mine) return colorFor(userId);
  if (mine.color) return mine.color;
  const all = db.prepare('SELECT user_id AS id, color FROM members WHERE project_id = ? ORDER BY rowid').all(projectId) as {
    id: string;
    color: string | null;
  }[];
  const used = COLORS.map((c) => all.filter((m) => m.color === c).length);
  const set = db.prepare('UPDATE members SET color = ? WHERE project_id = ? AND user_id = ?');
  let got = colorFor(userId);
  for (const m of all) {
    if (m.color) continue;
    // Their usual one, or the next one that the fewest have.
    let n = COLORS.indexOf(colorFor(m.id));
    const least = Math.min(...used);
    while (used[n] > least) n = (n + 1) % COLORS.length;
    used[n]++;
    set.run(COLORS[n], projectId, m.id);
    if (m.id === userId) got = COLORS[n];
  }
  return got;
}
