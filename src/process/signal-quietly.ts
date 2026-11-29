import { assertSignalablePid } from './assert-signalable-pid';

/**
 * Send a signal to a process (or a group: a negative pid); an already finished one is not an error.
 * A pid outside `assertSignalablePid` (0, ±1, not an integer) is refused without a signal.
 */
export const signalQuietly = (pid: number, signal: NodeJS.Signals): boolean => {
  assertSignalablePid(pid);
  try {
    process.kill(pid, signal);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
      return false;
    }
    throw error;
  }
};
