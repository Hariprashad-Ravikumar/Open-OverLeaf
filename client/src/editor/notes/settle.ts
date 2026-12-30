import * as Y from 'yjs';
import { deletionMap, settle } from '../../../../shared/tracking';
import { get } from '../../api';
import { live, type DocLink } from '../../live';

const PATIENCE = 10_000;
/** What was taken back needs a moment to reach the server. */
const LAST = 3_000;

/** Decides on suggestions in a file that no editor has open. Answers with a way to take it back, which works until `done`. */
export async function settleAway(projectId: string, file: string, ids: string[], accept: boolean): Promise<{ undo: () => void; done: () => void }> {
  const { docId } = await get<{ docId: string }>(`/api/projects/${projectId}/doc?path=${encodeURIComponent(file)}`);
  const doc = new Y.Doc();
  const link: DocLink = live.doc(projectId, docId, doc);
  // Nobody is reading here, so the others see no cursor.
  link.awareness.setLocalState(null);
  const end = () => {
    link.destroy();
    doc.destroy();
  };
  try {
    await new Promise<void>((done, failed) => {
      if (link.synced) return done();
      const t = setTimeout(() => failed(new Error('Could not reach the file. Try again.')), PATIENCE);
      link.once('sync', () => (clearTimeout(t), done()));
    });
  } catch (e) {
    end();
    throw e;
  }
  const manager = new Y.UndoManager([doc.getText('content'), deletionMap(doc)], { trackedOrigins: new Set(['review']) });
  doc.transact(() => settle(doc, ids, accept), 'review');
  return { undo: () => void manager.undo(), done: () => void setTimeout(end, LAST) };
}
