import type { SettleState } from './settle-state.type';

/**
 * The outcome of a window. `state` — what was going on with the work AT THE MOMENT of the boundary (or when it
 * settled before the boundary). `boundary`: `reached` — the boundary came
 * (the event resolved or the turns ran out), `rejected` — the boundary promise
 * rejected (`reason`), `settled-first` — the work settled before the boundary.
 * `immediate` — the boundary event resolved right away without giving the event loop a single
 * macrotask: a zero-length window. `short` — the event window was closed by the loop itself
 * (`setImmediate`, `nextTick`) earlier than two turns (for a window of turns —
 * `false`).
 */
export interface WindowOutcome<T> {
  readonly state: SettleState<T>;
  readonly boundary: 'reached' | 'rejected' | 'settled-first';
  readonly reason?: unknown;
  readonly immediate: boolean;
  readonly short: boolean;
}
