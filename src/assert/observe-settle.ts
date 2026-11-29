import type { SettleState } from './settle-state.type';

/**
 * An observer of the work's outcome. It subscribes right away, so a refusal of the work
 * that happens later does not become "unhandled": it will be seen by whoever
 * asks `state()`, or by whoever waits for the work themselves.
 *
 * It takes an already made promise, not a thenable: `Promise.resolve(thenable)` calls
 * its `then` — a lazy query builder would run the query on every
 * such call. The caller converts, exactly once (`asPromise`).
 */
export const observeSettle = <T>(work: Promise<T>): { state(): SettleState<T> } => {
  let state: SettleState<T> = { kind: 'pending' };
  work.then(
    (value) => {
      state = { kind: 'resolved', value };
    },
    (reason: unknown) => {
      state = { kind: 'rejected', reason };
    },
  );
  return { state: () => state };
};
