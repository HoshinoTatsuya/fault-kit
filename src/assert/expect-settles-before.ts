import { asPromise } from './as-promise';
import type { Deadline } from './deadline.type';
import { describeSettle } from './describe-settle';
import { FaultAssertionError } from './fault-assertion.error';
import { runWindow } from './run-window';

/**
 * "Happened before the deadline". The work settled before the boundary — its value
 * (or its refusal, as is: "failed fast" is an outcome too, and checking it is up to the
 * caller); the boundary came earlier — `FaultAssertionError`. An outcome
 * that arrived through a chain of microtasks already AFTER the boundary event is late.
 *
 * The boundary is an event or a number of loop turns (see `Deadline`), not a clock
 * threshold: a threshold on a busy machine is a flake. A rejection of the boundary promise also
 * means the boundary came: a witness that failed before the work still marked
 * the moment (the reason is in the refusal text).
 */
export const expectSettlesBefore = async <T>(
  work: PromiseLike<T>,
  deadline: Deadline,
  label = 'work',
): Promise<T> => {
  const outcome = await runWindow(asPromise(work), deadline);
  if (outcome.state.kind === 'resolved') {
    return outcome.state.value;
  }
  if (outcome.state.kind === 'rejected') {
    throw outcome.state.reason;
  }
  const witness =
    outcome.boundary === 'rejected'
      ? ` (deadline witness ${describeSettle({ kind: 'rejected', reason: outcome.reason })})`
      : '';
  throw new FaultAssertionError(`${label}: did not settle before the deadline${witness}`);
};
