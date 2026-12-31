/** Errors that belong to one connection, one file or one statement. What went wrong is over, and nothing else is touched. */
const PASSING = /^(E[A-Z0-9]+|ERR_(SQLITE|STREAM|HTTP|SOCKET)_\w+|WS_ERR_\w+)$/;
const MOST_A_MINUTE = 20;

/**
 * The last net under everything that is not a request: sockets and timers. Requests catch their own errors.
 *
 * Node ends the process on an error nobody caught, because it can't know what is half done. Here that would throw
 * everybody out of every project for the sake of one connection or one write that failed. An open document is a
 * whole by itself and is written as a whole, so going on can't carry a fault from one into another. What is not
 * known to be harmless makes the server save the open documents first, and when such errors keep coming, it stops,
 * so that Docker or systemd starts it fresh.
 */
export function strayErrors(save: () => void, giveUp: () => void, now = Date.now): (e: unknown) => void {
  let recent: number[] = [];
  return (e) => {
    const code = String((e as { code?: unknown } | null)?.code ?? '');
    if (PASSING.test(code)) return console.error('[server]', code, (e as Error).message);
    console.error('[server] An unexpected error. The open documents are saved and the server goes on.', e);
    save();
    recent = [...recent.filter((t) => t > now() - 60_000), now()];
    if (recent.length > MOST_A_MINUTE) giveUp();
  };
}
