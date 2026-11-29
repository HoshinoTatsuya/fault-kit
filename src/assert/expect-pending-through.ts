import { asPromise } from './as-promise';
import type { Deadline } from './deadline.type';
import { describeSettle } from './describe-settle';
import { FaultAssertionError } from './fault-assertion.error';
import { runWindow } from './run-window';

/**
 * "Did not happen within the window": the work did not settle — neither with an answer nor with a REFUSAL —
 * before the boundary came. Exactly what tells a frozen network from a
 * broken one: a client answers a break with an error, a freeze with nothing.
 *
 * The window must EXIST, otherwise "did not happen" means nothing. That is why it is a refusal
 * of the assertion, not a green result, when:
 * - the window witness rejected (a direct client is not connected — there was not a single exchange);
 * - the witness resolved right away without giving the event loop a single macrotask
 *   (`Promise.resolve()`, a loop of zero calls, an event that happened before the call);
 * - `{ turns: 0 }`;
 * - an event witness that the loop itself closed (`nextTurn()`, two
 *   `setImmediate`) earlier than two turns: within such a window not a single
 *   network exchange makes it, even with a server in the same process — "did not arrive" would be
 *   green on a server that answers correctly. A witness resolved by I/O
 *   (an answer from another process) is a real exchange even in one turn.
 *   For work without I/O the window is set in turns — `{ turns: N }`.
 *
 * A refusal of the work AFTER the check is already handled by this call (an observer
 * is subscribed), so it does not become unhandled; the caller may wait for the same
 * work further and will see its outcome.
 */
export const expectPendingThrough = async (
  work: PromiseLike<unknown>,
  window: Deadline,
  label = 'work',
): Promise<void> => {
  if ('turns' in window && window.turns === 0) {
    throw new RangeError('a window of zero turns checks nothing: at least 1 is needed');
  }
  const outcome = await runWindow(asPromise(work), window);
  if (outcome.state.kind !== 'pending') {
    throw new FaultAssertionError(
      `${label}: ${describeSettle(outcome.state)} inside the window where it should not have`,
    );
  }
  if (outcome.boundary === 'rejected') {
    throw new FaultAssertionError(
      `${label}: the window witness rejected (${describeSettle({ kind: 'rejected', reason: outcome.reason })}) — the window is not proven`,
    );
  }
  if (outcome.immediate) {
    throw new FaultAssertionError(
      `${label}: the window witness resolved right away without giving the event loop a single macrotask — a zero-length window`,
    );
  }
  if (outcome.short) {
    throw new FaultAssertionError(
      `${label}: the window witness was closed by a loop turn earlier than two turns — within such a window not a single ` +
        'network exchange makes it even on a correct server; for work without I/O set { turns: N }',
    );
  }
};
