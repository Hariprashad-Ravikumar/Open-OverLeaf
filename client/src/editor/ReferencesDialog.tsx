import type { ComponentProps } from 'react';
import { Modal } from '../components/ui';
import { References } from './references/References';

/** The references in a window. */
export function ReferencesDialog({ onClose, ...props }: ComponentProps<typeof References> & { onClose: () => void }) {
  return (
    <Modal title="References" onClose={onClose} wide className="refs-window">
      <References {...props} />
    </Modal>
  );
}
