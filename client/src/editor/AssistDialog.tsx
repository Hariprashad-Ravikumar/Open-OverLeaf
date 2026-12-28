import { useState } from 'react';
import { post } from '../api';
import { Icon, Modal, Spinner } from '../components/ui';

const IDEAS = ['Fix grammar and spelling only', 'Make it shorter', 'Make it clearer for readers outside the field', 'Translate to English'];

/** Rewrites the selected passage, or writes a new one, with the model the admin set up. */
export function AssistDialog({
  projectId,
  selected,
  onApply,
  onClose,
}: {
  projectId: string;
  selected: string;
  onApply: (text: string) => void;
  onClose: () => void;
}) {
  const [instruction, setInstruction] = useState('');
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
    <Modal title={selected ? 'Rewrite the selection' : 'Write LaTeX from a description'} onClose={onClose} wide>
      {selected && <pre className="raw-log assist-text">{selected}</pre>}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (instruction.trim()) void go();
        }}
      >
        <input
          autoFocus
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          placeholder={selected ? 'What should change?' : 'A 3 by 4 table of masses and errors, with booktabs'}
          aria-label="Instruction"
        />
        <button className="primary" disabled={busy || !instruction.trim()}>
          {busy ? <Spinner /> : 'Go'}
        </button>
      </form>
      {selected && !result && (
        <div className="row wrap">
          {IDEAS.map((i) => (
            <button key={i} className="small" disabled={busy} onClick={() => (setInstruction(i), void go(i))}>
              {i}
            </button>
          ))}
        </div>
      )}
      {error && <div className="banner warn inline">{error}</div>}
      {result && (
        <>
          <textarea rows={8} className="mono" value={result} onChange={(e) => setResult(e.target.value)} aria-label="Result" />
          <div className="row end">
            <span className="muted small">Goes in as a suggestion, so you or a co-author can still reject it. Check facts and citations yourself.</span>
            <button className="primary" onClick={() => onApply(result)}>
              <Icon name="check" /> {selected ? 'Suggest this' : 'Insert'}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
