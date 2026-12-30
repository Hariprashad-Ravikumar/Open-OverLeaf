import { useState } from 'react';
import type { DeskPaper } from '../../../shared/desk';
import { useFile } from '../live';
import { Link } from '../router';

/** The top of the first page, or a sheet with only the title on it until there is a picture. `now` is for one that is in view from the start. A second sheet shows behind it when there are more pages. */
export function Sheet({ p, now }: { p: DeskPaper; now?: boolean }) {
  const [broken, setBroken] = useState<string | null>(null);
  const src = useFile(p.thumb ? `/api/projects/${p.id}/thumb?t=${p.thumb}` : null);
  return (
    <Link to={`/project/${p.id}`} className={`first-page ${(p.pages ?? 1) > 1 ? 'more' : ''}`}>
      <span className="visually-hidden">Open {p.name}</span>
      {src && broken !== src ? (
        <img src={src} alt="" loading={now ? 'eager' : 'lazy'} onError={() => setBroken(src)} />
      ) : (
        <span className="first-page-blank" aria-hidden>
          {p.name}
        </span>
      )}
    </Link>
  );
}
