import { useCallback, useEffect, useState } from 'react';
import { get, type CompileResult, type ProjectInfo } from '../../api';
import { Icon, useTheme } from '../../components/ui';
import type { OutlineEntry } from '../outline';
import { PdfViewer } from '../PdfViewer';
import { useEvents } from '../shell/useEvents';

/** Only the pages, in a window of their own. They follow every compile of the project, for a second screen. */
export function PageTab({ projectId }: { projectId: string }) {
  const [build, setBuild] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [outline, setOutline] = useState<OutlineEntry[]>([]);
  const [error, setError] = useState('');
  const [theme] = useTheme();
  const latest = useCallback(
    () =>
      get<CompileResult | null>(`/api/projects/${projectId}/compile`).then(
        (r) => r?.pdf && setBuild(r.buildId),
        () => {},
      ),
    [projectId],
  );
  useEffect(() => {
    get<ProjectInfo>(`/api/projects/${projectId}`).then(
      (p) => {
        document.title = `${p.name}, the pages`;
        if (p.lastCompile?.pdf) setBuild(p.lastCompile.buildId);
      },
      (e) => setError((e as Error).message),
    );
    void latest();
  }, [projectId]);
  useEffect(() => {
    if (build)
      get<OutlineEntry[]>(`/api/projects/${projectId}/outline`).then(
        (l) => setOutline(Array.isArray(l) ? l : []),
        () => {},
      );
  }, [projectId, build]);
  useEvents(projectId, !error, null, {
    onLost: () => {},
    onNews: (ev) => {
      if (ev.type !== 'compile' || ev.part) return;
      setRunning(ev.state === 'running');
      if (ev.state === 'partial') setBuild(ev.buildId);
      else if (ev.state === 'done') void latest();
    },
    onBack: () => {
      setRunning(false);
      void latest();
    },
    onRefused: () => setError('Your access to this project changed. Open it again.'),
  });
  if (error)
    return (
      <div className="center-page">
        <div className="empty">
          <Icon name="alert" size={34} />
          <b>This project could not be opened</b>
          <p>{error}</p>
        </div>
      </div>
    );
  return (
    <main className="page-tab">
      <PdfViewer
        maxWidth={900}
        url={build ? `/api/projects/${projectId}/output.pdf?build=${build}` : null}
        outline={outline}
        remember={projectId}
        dark={theme === 'dark'}
        busy={running}
        end={
          <span className="muted small" role="status">
            {running ? 'Compiling' : build ? 'Follows every compile' : ''}
          </span>
        }
        none={
          <div className="empty">
            <Icon name="pdf" size={34} />
            <b>No PDF yet</b>
            <p>It shows here as soon as the paper is compiled in the editor.</p>
          </div>
        }
      />
    </main>
  );
}
