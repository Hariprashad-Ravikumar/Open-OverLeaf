import type { Status } from '../api';
import { Icon } from '../components/ui';

const LATEX: Record<string, { name: string; href: string; how: string }> = {
  darwin: { name: 'MacTeX', href: 'https://tug.org/mactex/', how: 'Install' },
  win32: { name: 'TeX Live', href: 'https://tug.org/texlive/windows.html', how: 'Install' },
  linux: {
    name: 'TeX Live',
    href: 'https://tug.org/texlive/quickinstall.html',
    how: 'Install latexmk and texlive-latex-extra with your package manager, or get',
  },
};
const platform = () => (window as { desktop?: { platform?: string } }).desktop?.platform ?? 'linux';

/** What the desktop app has to say above the projects: that LaTeX is missing, and that a newer version is out. */
export function DesktopLines({ status }: { status: Status }) {
  const tex = LATEX[platform()] ?? LATEX.linux;
  return (
    <>
      {!status.tex.latexmk && (
        <div className="banner warn">
          <Icon name="alert" />
          <span>
            LaTeX was not found on this computer, so papers can't be compiled yet. {tex.how}{' '}
            <a href={tex.href} target="_blank" rel="noreferrer">
              {tex.name}
            </a>
            , then close Open-OverLeaf and open it again. Everything else works without it.
          </span>
        </div>
      )}
      {status.newer && (
        <div className="banner info">
          <Icon name="download" />
          <span>
            Open-OverLeaf {status.newer} is out.{' '}
            <a href="https://github.com/Hariprashad-Ravikumar/Open-OverLeaf/releases/latest" target="_blank" rel="noreferrer">
              See what is new and download it
            </a>
            . The Help menu turns this line off.
          </span>
        </div>
      )}
    </>
  );
}
