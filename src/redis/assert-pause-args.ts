import { valueText } from '../value-text';
import { REDIS_PAUSE_MODE } from './redis-pause-mode.constant';

/** The pause duration must be a positive integer number of ms, the mode one of `REDIS_PAUSE_MODE`; otherwise a refusal without a command. */
export const assertPauseArgs = (ms: number, mode: unknown): void => {
  if (!Number.isSafeInteger(ms) || ms < 1) {
    throw new RangeError(`the pause duration must be a positive integer number of ms, got ${valueText(ms)}`);
  }
  if (mode !== REDIS_PAUSE_MODE.all && mode !== REDIS_PAUSE_MODE.write) {
    throw new RangeError(`unknown pause mode: ${valueText(mode)}`);
  }
};
