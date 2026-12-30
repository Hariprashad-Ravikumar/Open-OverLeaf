import { useEffect, useState } from 'react';
import { post, type LogEntry } from '../api';
import { Icon, Modal, Spinner } from '../components/ui';

/** Shows what the model says about an error, and its fix for the lines around it. */
export function ExplainDialog({
  projectId,
  entry,
  lines,
  onApply,
  onClose,
}: {
  projectId: string;
  entry: LogEntry;
  lines: string;
  onApply: (text: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    post<{ text: string }>(`/api/projects/${projectId}/assist`, {
      task: 'fix',
      instruction: `${entry.message}${entry.hint ? ` (${entry.hint})` : ''}`,
      text: lines,
      context: entry.context.slice(0, 2000),
    }).then(
      (r) => setText(r.text),
      (e) => setError((e as Error).message),
    );
  }, []);
  const code = text && /```(?:latex|tex)?\s*\n([\s\S]*?)\n?```/.exec(text)?.[1];
  const words = text?.replace(/```[\s\S]*?```/g, '').trim();
  return (
    <Modal
      title={`${entry.file}, line ${entry.line}`}
      onClose={onClose}
      wide
      footer={
        code && (
          <>
            <span className="modal-says muted small">It goes in as a suggestion that you can still reject.</span>
            <button className="primary" onClick={() => onApply(code)}>
              Suggest this fix
            </button>
          </>
        )
      }
    >
      <p>
        <b>{entry.message}</b>
      </p>
      {text === null && !error && (
        <p className="muted" role="status">
          <Spinner /> Asking the model
        </p>
      )}
      {error && (
        <div className="banner error inline" role="alert">
          <Icon name="alert" /> {error}
        </div>
      )}
      {words && <p className="explain">{words}</p>}
      {code && <pre className="raw-log assist-text">{code}</pre>}
    </Modal>
  );
}
