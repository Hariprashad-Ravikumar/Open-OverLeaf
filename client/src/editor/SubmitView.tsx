import { useState } from 'react';
import { Reply } from '../reply/Reply';
import { SubmitDialog } from './SubmitDialog';

interface Props {
  projectId: string;
  readOnly: boolean;
  /** Goes up when someone changes an answer to the reviewers. */
  version?: number;
  /** Someone asked for the check by name. */
  checking?: boolean;
  onOpen: (file: string, line?: number) => void;
}

/** What comes after writing: the check before the paper goes out, and the answers to its reviewers. */
export function SubmitView({ projectId, readOnly, version = 0, checking: start = false, onOpen }: Props) {
  const [checking, setChecking] = useState(start);
  return (
    <div className="submit-view">
      <div className="submit-start">
        <h1>Submit</h1>
        <button className="primary" onClick={() => setChecking(true)}>
          Check before you submit
        </button>
      </div>
      <Reply projectId={projectId} version={version} readOnly={readOnly} onOpen={onOpen} onClose={() => {}} />
      {checking && <SubmitDialog projectId={projectId} onOpen={(f, l) => (setChecking(false), onOpen(f, l))} onClose={() => setChecking(false)} />}
    </div>
  );
}
