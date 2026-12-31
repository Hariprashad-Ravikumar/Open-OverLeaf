import { useCallback, useEffect } from 'react';
import type { ProjectInfo } from '../../api';
import { navigate, place, useLocation } from '../../router';
import { usePersisted } from '../hooks';
import { modeOf, startMode, withMode, type Mode } from '../modes';

/** The mode in the address. A project opens where this person was in it last. */
export function useMode(project: ProjectInfo | null, projectId: string, phone: boolean): [Mode, (m: Mode) => void] {
  const loc = useLocation();
  const [last, setLast] = usePersisted<Mode | null>(`ool.mode.${projectId}`, null);
  const asked = modeOf(loc);
  const mode = startMode(asked, last, { role: project?.role ?? 'owner', guest: !!project?.me.guest }, phone);
  useEffect(() => {
    // Someone may have chosen a mode since this was drawn.
    const now = modeOf(place());
    if (project && (!now || (now === asked && now !== mode))) navigate(withMode(place(), mode), true);
  }, [project, asked, mode, loc]);
  const go = useCallback(
    (m: Mode) => {
      setLast(m);
      if (m !== modeOf(place())) navigate(withMode(place(), m));
    },
    [setLast],
  );
  return [mode, go];
}
