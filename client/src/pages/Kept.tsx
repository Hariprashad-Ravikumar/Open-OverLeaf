import { Icon } from '../components/ui';
import { usePersisted } from '../editor/hooks';
import { useHere } from '../live';
import { navigate } from '../router';

/** Where the papers of the edition without a server are. Said once, until it is read. */
export function Kept({ some }: { some: boolean }) {
  const { keeps, problem } = useHere();
  const [read, setRead] = usePersisted('ool.kept', false);
  if (problem || !keeps)
    return (
      <div className="banner warn" role="alert">
        <Icon name="alert" /> {problem ?? 'This browser refuses to keep anything for this site. Projects are gone when you close the tab.'}
      </div>
    );
  // The empty desk says it in its own words.
  if (read || !some) return null;
  return (
    <div className="banner info">
      <Icon name="info" /> <span>Your projects are kept in this browser and nowhere else. Back up what you can't lose.</span>
      <button className="small" onClick={() => (setRead(true), navigate('/account'))}>
        Back up
      </button>
      <button className="small ghost" onClick={() => setRead(true)}>
        Got it
      </button>
    </div>
  );
}
