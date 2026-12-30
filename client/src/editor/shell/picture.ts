/** The top of the first page, small, for the projects page. Null when the browser can't draw it. */
export async function pictureOf(page: HTMLCanvasElement): Promise<Blob | null> {
  const c = document.createElement('canvas');
  c.width = 480;
  c.height = 400;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx || !page.width) return null;
  ctx.imageSmoothingQuality = 'high';
  const white = () => {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
  };
  // Paper has wide margins. A small copy shows where the text is, and the picture is cut close to it.
  white();
  const scale = Math.min(c.width / page.width, c.height / page.height);
  const [w, h] = [Math.floor(page.width * scale), Math.floor(page.height * scale)];
  ctx.drawImage(page, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  let [left, top, right] = [w, h, 0];
  for (let i = 0; i < px.length; i += 4) {
    if (px[i] + px[i + 1] + px[i + 2] > 660) continue;
    const x = (i / 4) % w;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, Math.floor(i / 4 / w));
  }
  if (right <= left) [left, top, right] = [0, 0, w];
  const pad = w * 0.05;
  const cut = Math.min(page.width, Math.max((right - left + 2 * pad) / scale, page.width * 0.55));
  const x = Math.max(0, Math.min((left + right) / 2 / scale - cut / 2, page.width - cut));
  const y = Math.max(0, (top - pad) / scale);
  // A slide is wider than it is tall, and the picture ends where the slide does.
  if ((cut * c.height) / c.width > page.height - y) c.height = Math.round(((page.height - y) * c.width) / cut);
  white();
  ctx.drawImage(page, x, y, cut, (cut * c.height) / c.width, 0, 0, c.width, c.height);
  return new Promise((done) => c.toBlob(done, 'image/webp', 0.82));
}
