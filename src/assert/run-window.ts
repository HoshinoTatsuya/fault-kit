import { valueText } from '../value-text';
import { afterMicrotaskDrain } from './after-microtask-drain';
import type { Deadline } from './deadline.type';
import { nextTurn } from './next-turn';
import { observeSettle } from './observe-settle';
import { watchTurns } from './watch-turns';
import type { WindowOutcome } from './window-outcome.type';

/**
 * Live through the window until the boundary or until the work settled, and return
 * what was going on with the work AT THE MOMENT of the boundary.
 *
 * A window of turns checks the outcome after EACH turn. An event window
 * takes the work's state right in the event callback: work resolved by
 * a chain of microtasks AFTER the boundary does not count as having made it (previously
 * up to three links counted). A rejection of the boundary promise means the boundary came,
 * but with `boundary: 'rejected'`: the caller decides whether such a window proves
 * anything. An event window is watched by `watchTurns`: whether two loop turns have passed.
 */
export const runWindow = async <T>(work: Promise<T>, deadline: Deadline): Promise<WindowOutcome<T>> => {
  const observed = observeSettle(work);
  if ('turns' in deadline) {
    if (!Number.isSafeInteger(deadline.turns) || deadline.turns < 0) {
      throw new RangeError(
        `the number of turns must be a non-negative integer, got ${valueText(deadline.turns)}`,
      );
    }
    // First — draining the microtask queue (without a single macrotask): an outcome
    // that came through a chain of microtasks fits even into a window of zero turns.
    await new Promise<void>((resolve) => afterMicrotaskDrain(resolve));
    for (let turn = 0; turn < deadline.turns && observed.state().kind === 'pending'; turn += 1) {
      await nextTurn();
    }
    const state = observed.state();
    return {
      state,
      boundary: state.kind === 'pending' ? 'reached' : 'settled-first',
      immediate: false,
      short: false,
    };
  }
  // Our own pair of turns — earlier than any macrotask set later: a witness shorter than two turns is visible.
  const turns = watchTurns();
  let drained = false;
  afterMicrotaskDrain(() => {
    drained = true;
  });
  try {
    return await new Promise<WindowOutcome<T>>((resolve) => {
      work.then(
        () =>
          resolve({
            state: observed.state(),
            boundary: 'settled-first',
            immediate: false,
            short: turns.closedByLoopEarly(),
          }),
        () =>
          resolve({
            state: observed.state(),
            boundary: 'settled-first',
            immediate: false,
            short: turns.closedByLoopEarly(),
          }),
      );
      Promise.resolve(deadline).then(
        () =>
          resolve({
            state: observed.state(),
            boundary: 'reached',
            immediate: !drained,
            short: turns.closedByLoopEarly(),
          }),
        (reason: unknown) =>
          resolve({
            state: observed.state(),
            boundary: 'rejected',
            reason,
            immediate: !drained,
            short: turns.closedByLoopEarly(),
          }),
      );
    });
  } finally {
    turns.stop();
  }
};
