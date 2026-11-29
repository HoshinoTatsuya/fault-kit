import { clearImmediate, setImmediate } from 'node:timers';

import { realProcess } from '../real-process';

/**
 * Timers that jest fake timers do not substitute: `setImmediate` from
 * the `node:timers` module (jest substitutes the global, not the module) and `nextTick`
 * of the real process, taken when the module loads. Under `jest.useFakeTimers()`
 * the package's turns go by the real event loop instead of hanging until
 * `jest.advanceTimersByTime`.
 */
export const REAL_TIMERS = Object.freeze({
  setImmediate,
  clearImmediate,
  nextTick: realProcess.nextTick.bind(realProcess),
});
