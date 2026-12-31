import { Logo } from '../../components/ui';

/** The frame of the screen while a project is on its way, so that nothing jumps when it is there. */
export function Opening() {
  return (
    <div className="ed" role="status" aria-label="Opening the project">
      <header className="topbar">
        <div className="topbar-start">
          <span className="brand">
            <Logo size={24} />
          </span>
          <span className="skeleton opening-name" />
        </div>
      </header>
      <div className="ed-body">
        <div className="left-column opening-column">
          {[72, 58, 64, 46].map((width) => (
            <span key={width} className="skeleton line" style={{ width: `${width}%` }} />
          ))}
        </div>
        <div className="pane opening-sheet" />
      </div>
    </div>
  );
}
