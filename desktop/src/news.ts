import { app, session } from 'electron';
import { newer } from './find.js';
import type { SettingsFile } from './settings.js';

export const PROJECT = 'https://github.com/Hariprashad-Ravikumar/Open-OverLeaf';
const LATEST = 'https://api.github.com/repos/Hariprashad-Ravikumar/Open-OverLeaf/releases/latest';
const DAY = 86400_000;

/** Asks GitHub for the last release. Null when this is the newest. */
export async function look(settings: SettingsFile): Promise<string | null> {
  // The pages have the usual session, and from there nothing goes to the network.
  const r = await session
    .fromPartition('news')
    .fetch(LATEST, { headers: { accept: 'application/vnd.github+json' }, credentials: 'omit', signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`GitHub answered with ${r.status}`);
  const found = newer(((await r.json()) as { tag_name?: unknown }).tag_name, app.getVersion());
  settings.save({ lookedAt: Date.now(), newest: found ?? '' });
  return found;
}

/** Looks once a day for as long as that is on. What it finds goes to the page, which has a line for it. */
export function lookDaily(settings: SettingsFile, tell: (version: string | null) => void) {
  const known = () => (settings.now.lookForNew === false ? null : newer(settings.now.newest, app.getVersion()));
  const go = () => {
    tell(known());
    if (settings.now.lookForNew === false || Date.now() - (settings.now.lookedAt ?? 0) < DAY) return;
    look(settings)
      .then(() => tell(known()))
      // Without a connection it tries again later.
      .catch((e: Error) => console.error('[news]', e.message));
  };
  go();
  setInterval(go, DAY / 6).unref();
  return go;
}
