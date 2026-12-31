import { isLoopback } from '../../../shared/loopback';
import { Icon } from '../components/ui';

/** Over links that somebody will send: what this page's address means for them. Nothing when others can reach it, as far as the address says. */
export function LinkReach({ before = false }: { before?: boolean }) {
  if (!isLoopback(location.hostname)) return null;
  return (
    <div className="banner warn inline" role="note">
      <Icon name="alert" />
      <span>
        {__BROWSER_EDITION__
          ? `${before ? 'A link from here would open' : 'These links open'} only on this computer, because this page is at ${location.hostname}. To share, open the browser edition at an https address that the others can reach.`
          : `These links open only on this computer, because you have opened the server as ${location.hostname}. Others need the address of a server that they can reach.`}
      </span>
    </div>
  );
}

/** Nobody hears of anything outside the app, and people who come from other editors expect mail. */
export const NoMail = () => (
  <p className="muted small">Open-OverLeaf sends no mail. Send a link yourself, and tell people when there is something new for them.</p>
);
