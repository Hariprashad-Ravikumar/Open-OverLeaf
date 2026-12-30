/** Lets everybody who waits for an answer have it. */
export const pause = () => new Promise((go) => setImmediate(go));

/** Does something long in turns of 20 ms, so that everybody else is answered in between. */
export async function inTurns<T>(steps: Generator<void, T>): Promise<T> {
  for (let since = performance.now(); ;) {
    const r = steps.next();
    if (r.done) return r.value;
    if (performance.now() - since > 20) {
      await pause();
      since = performance.now();
    }
  }
}
