import { REAL_TIMERS } from './real-timers';

/**
 * One turn of the event loop: `setImmediate`, not a microtask — that one lets
 * neither timers nor I/O through. The real `setImmediate`
 * (`REAL_TIMERS`): under jest fake timers the turn does not hang.
 */
export const nextTurn = (): Promise<void> =>
  new Promise<void>((resolve) => REAL_TIMERS.setImmediate(resolve));
