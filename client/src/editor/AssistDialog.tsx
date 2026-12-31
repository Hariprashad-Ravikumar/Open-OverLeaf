import { useState } from 'react';
import { post } from '../api';
import { Icon, Modal, Spinner } from '../components/ui';

const IDEAS = ['Fix grammar and spelling only', 'Make it shorter', 'Make it clearer for readers outside the field', 'Translate to English'];

/** Rewrites the selected passage, or writes a new one, with the model the admin set up. */
export function AssistDialog({
  projectId,
  selected,
  ask = '',
  onApply,
  onClose,
}: {
  projectId: string;
  selected: string;
  /** What to ask for, to start with. */
  ask?: string;
  onApply: (text: string) => void;
  onClose: () => void;
}) {
  const [instruction, setInstruction] = useState(ask);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async (text = instruction) => {
    setBusy(true);
    setError('');
    try {
      const r = await post<{ text: string }>(`/api/projects/${projectId}/assist`, { task: selected ? 'rewrite' : 'write', text: selected, instruction: text });
      setResult(r.text);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={selected ? 'Rewrite the selection' : 'Write LaTeX from a description'}
      onClose={onClose}
      wide
      footer={
        result !== null && (
          <>
            <span className="modal-says muted small">
              It goes in as a suggestion, so you or a co-author can still reject it. Check facts and citations yourself.
            </span>
            <button className="primary" disabled={!result.trim()} onClick={() => onApply(result)}>
              Suggest this
            </button>
          </>
        )
      }
    >
      {selected && <pre className="raw-log assist-text">{selected}</pre>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (instruction.trim()) void go();
        }}
      >
        <label htmlFor="assist-ask">{selected ? 'What should change?' : 'What should it write?'}</label>
        <div className="row">
          <input
            id="assist-ask"
            autoFocus
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            placeholder={selected ? 'Say it in half as many words' : 'A 3 by 4 table of masses and errors, with booktabs'}
          />
          <button className={result === null ? 'primary' : ''} disabled={busy || !instruction.trim()}>
            {busy && <Spinner />} {result !== null ? 'Try again' : selected ? 'Rewrite it' : 'Write it'}
          </button>
        </div>
      </form>
      {selected && result === null && (
        <div className="row wrap">
          {IDEAS.map((i) => (
            <button key={i} className="small" disabled={busy} onClick={() => (setInstruction(i), void go(i))}>
              {i}
            </button>
          ))}
        </div>
      )}
      {error && (
        <div className="banner error inline" role="alert">
          <Icon name="alert" /> {error}
        </div>
      )}
      {result !== null && <textarea rows={8} className="mono" value={result} onChange={(e) => setResult(e.target.value)} aria-label="Result" />}
    </Modal>
  );
}
