export interface Placed {
  id: string;
  /** Where its words stand, in pixels from the top of the column. */
  want: number;
  height: number;
}

/**
 * Puts notes one below the other without overlap, each as near to its words as it can be. The active note stands
 * exactly beside its words, and the others make room for it. `notes` are in the order of the text.
 */
export function stack(notes: Placed[], active: string | null, gap = 6): Map<string, number> {
  const tops = new Map<string, number>();
  const down = (from: number, floor: number) => {
    for (const n of notes.slice(from)) {
      const top = Math.max(n.want, floor);
      tops.set(n.id, top);
      floor = top + n.height + gap;
    }
  };
  const at = notes.findIndex((n) => n.id === active);
  // Where they stand when none is open. One that has no need to move stays there.
  down(0, 0);
  if (at < 0) return tops;
  let ceiling = Math.max(0, notes[at].want);
  for (let i = at - 1; i >= 0; i--) {
    const top = Math.min(tops.get(notes[i].id)!, ceiling - gap - notes[i].height);
    tops.set(notes[i].id, top);
    ceiling = top;
  }
  // Too many notes above the active one to fit over it: they start at the top and it gives way.
  if (ceiling < 0) down(0, 0);
  else down(at, Math.max(0, notes[at].want));
  return tops;
}

/** For a narrow column: notes that stand on the same line, or nearly, share one mark. */
export function groups<T extends { want: number }>(notes: T[], near = 26): T[][] {
  const out: T[][] = [];
  for (const n of notes) {
    const last = out[out.length - 1];
    if (last && n.want - last[0].want < near) last.push(n);
    else out.push([n]);
  }
  return out;
}
