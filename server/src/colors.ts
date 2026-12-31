import type { DB } from './db.js';

/** Each has a contrast of 4.5 to 1 or more with the white letters on it. */
const COLORS = ['#e11d48', '#2563eb', '#15803d', '#b45309', '#7c3aed', '#0e7490', '#db2777', '#4d7c0f', '#c2410c', '#4f46e5'];

export function colorFor(id: string): string {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}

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
