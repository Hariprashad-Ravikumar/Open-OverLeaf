import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { get, type Role, type Symbols } from '../../api';
import type { BibFile } from '../../../../shared/references';
import { Check } from './Check';
import { FindPapers } from './FindPapers';
import { InPaper } from './InPaper';
import { Links } from './Links';
import { RefsContext, type RefsProject } from './shared';
import { YourLibrary } from './YourLibrary';

export type RefsTab = 'paper' | 'library' | 'find' | 'check' | 'links';

interface Props {
  projectId: string;
  role: Role;
  /** New entries and fixes become suggestions. */
  suggesting: boolean;
  /** What is known already, so that the list is there at once. */
  symbols: Symbols | null;
  /** Changes when files of the project change. */
  version: number;
  start?: RefsTab;
  /** Cites a paper at the cursor. */
  onCite: (key: string) => void;
  onOpen?: (file: string, line: number) => void;
}

/** Everything about the bibliography. It fills its place, from a panel 300 px wide to a window. */
export function References({ projectId, role, suggesting, symbols: before, version, start = 'paper', onCite, onOpen }: Props) {
  const [tab, setTab] = useState<RefsTab>(start);
  const [symbols, setSymbols] = useState(before);
  const [bibs, setBibs] = useState<{ files: BibFile[]; pick: string }>({ files: [], pick: 'references.bib' });
  const [chosen, setChosen] = useState('');
  const [round, setRound] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  const reload = useCallback(() => setRound((n) => n + 1), []);
  useEffect(() => {
    let off = false;
    get<Symbols>(`/api/projects/${projectId}/symbols`).then(
      (s) => !off && setSymbols(s),
      () => {},
    );
    get<{ files: BibFile[]; pick: string }>(`/api/projects/${projectId}/refs/files`).then(
      (b) => !off && setBibs(b),
      () => {},
    );
    return () => {
      off = true;
    };
  }, [projectId, version, round]);

  const file = chosen && bibs.files.some((f) => f.path === chosen && !f.linked) ? chosen : bibs.pick;
  const context = useMemo<RefsProject>(
    () => ({ projectId, role, suggesting, symbols, files: bibs.files, file, setFile: setChosen, reload, version: version * 1000 + round, onCite, onOpen }),
    [projectId, role, suggesting, symbols, bibs, file, reload, version, round, onCite, onOpen],
  );

  const server = !__BROWSER_EDITION__;
  const tabs: [RefsTab, string][] = [
    ['paper', 'In this paper'],
    ['library', 'Your library'],
    ...(server && role !== 'viewer' ? [['find', 'Find papers'] as [RefsTab, string]] : []),
    ['check', 'Check'],
    ...(server && (role === 'owner' || role === 'editor') ? [['links', 'Zotero and links'] as [RefsTab, string]] : []),
  ];
  const onKey = (e: KeyboardEvent) => {
    const at = tabs.findIndex(([id]) => id === tab);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = (to + tabs.length) % tabs.length;
    setTab(tabs[next][0]);
    list.current?.querySelectorAll<HTMLElement>('[role=tab]')[next]?.focus();
  };

  return (
    <RefsContext value={context}>
      <div className="refs">
        <div className="refs-tabs" role="tablist" aria-label="References" ref={list} onKeyDown={onKey}>
          {tabs.map(([id, label]) => (
            <button
              key={id}
              role="tab"
              id={`refs-tab-${id}`}
              aria-selected={tab === id}
              aria-controls="refs-body"
              tabIndex={tab === id ? 0 : -1}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="refs-body" role="tabpanel" id="refs-body" aria-labelledby={`refs-tab-${tab}`}>
          {tab === 'paper' && <InPaper onFind={tabs.some(([id]) => id === 'find') ? () => setTab('find') : undefined} />}
          {tab === 'library' && <YourLibrary />}
          {tab === 'find' && <FindPapers />}
          {tab === 'check' && <Check />}
          {tab === 'links' && <Links />}
        </div>
      </div>
    </RefsContext>
  );
}
