import type { ProcessInfo } from './process-info.type';

/**
 * The same table entry is the same process: pid, start moment and command. A pid
 * is reused, the start moment on macOS has a precision of a second; the command
 * narrows the match further. A process that changed its command (exec) counts as
 * another one — for cleanup that is the safe side: no extra process is killed.
 */
export const sameProcess = (a: ProcessInfo, b: ProcessInfo): boolean =>
  a.pid === b.pid && a.startedAt === b.startedAt && a.command === b.command;
