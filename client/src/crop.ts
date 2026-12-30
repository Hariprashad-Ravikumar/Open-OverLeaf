/** Where to cut a page, from the dark spots in it. Never narrower than 60 percent of the page. */
export function cropTo(px: ArrayLike<number>, w: number, h: number): { left: number; top: number; width: number } {
  let [left, top, right] = [w, h, 0];
  for (let i = 0; i < w * h; i++) {
    if (px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2] > 660) continue;
    const x = i % w;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, Math.floor(i / w));
  }
  if (right <= left) return { left: 0, top: 0, width: w };
  const pad = w * 0.06;
  // As much from the left as from the right, so that what is centered on the page stays centered.
  const width = Math.min(w, Math.max(w - 2 * Math.min(left, w - 1 - right) + 2 * pad, w * 0.6));
  return { left: (w - width) / 2, top: Math.max(0, top - pad * 1.5), width };
}
