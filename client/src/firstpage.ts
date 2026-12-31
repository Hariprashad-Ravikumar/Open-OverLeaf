import { api } from './api';
import { cropTo } from './crop';
import { live } from './live';

const WIDTH = 480;
const HEIGHT = 624;

/**
 * The top of a first page as a small picture. Paper has wide margins, so it is cut close to the text.
 * Null where there is nothing to draw on.
 */
export async function pictureOf(page: HTMLCanvasElement): Promise<Blob | null> {
  const c = document.createElement('canvas');
  c.width = WIDTH;
  c.height = HEIGHT;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx || !page.width) return null;
  ctx.imageSmoothingQuality = 'high';
  const white = () => {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
  };
  // A small copy shows where the text is.
  white();
  const scale = Math.min(c.width / page.width, c.height / page.height);
  const [w, h] = [Math.floor(page.width * scale), Math.floor(page.height * scale)];
  ctx.drawImage(page, 0, 0, w, h);
  const cut = cropTo(ctx.getImageData(0, 0, w, h).data, w, h);
  const [x, y, width] = [cut.left / scale, cut.top / scale, cut.width / scale];
  // A slide is wider than it is tall, and the picture ends where the slide does.
  if ((width * c.height) / c.width > page.height - y) c.height = Math.round(((page.height - y) * c.width) / width);
  white();
  ctx.drawImage(page, x, y, width, (width * c.height) / c.width, 0, 0, c.width, c.height);
  return new Promise((resolve) => c.toBlob(resolve, 'image/webp', 0.82));
}

export const sendPicture = (projectId: string, picture: Blob) => api('PUT', `/api/projects/${projectId}/thumb`, picture, { raw: true });

/** Draws the first page of a project's last PDF and saves the picture. False when that is not possible here. */
export async function drawPicture(projectId: string): Promise<boolean> {
  if (!document.createElement('canvas').getContext('2d')) return false;
  const { firstPage } = await import('./pdfpage');
  const src = await live.file(`/api/projects/${projectId}/output.pdf`);
  try {
    const picture = await pictureOf(await firstPage(src, WIDTH * 1.8));
    if (picture) await sendPicture(projectId, picture);
    return !!picture;
  } finally {
    if (src.startsWith('blob:')) URL.revokeObjectURL(src);
  }
}
