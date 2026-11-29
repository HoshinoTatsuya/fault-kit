import { readdir } from 'node:fs/promises';

import { PROC_READ_CONCURRENCY } from './proc-read-concurrency.constant';
import type { ProcessInfo } from './process-info.type';
import { readProcEntry } from './read-proc-entry';

/**
 * The Linux process table from `/proc`: without `ps`, which minimal images
 * lack, and whose busybox version does not know the needed columns.
 *
 * No more than `PROC_READ_CONCURRENCY` processes are read at once: `Promise.all`
 * over all pids opened thousands of files at once and hit the descriptor limit
 * (EMFILE). Only a process that cannot be read or is already gone is skipped
 * (ENOENT, ESRCH — exited during the read; EACCES, EPERM — a foreign one with
 * `hidepid`). Any other error is a refusal: a silently lost process means
 * "no orphans" when there are some.
 */
export const readProcTable = async (): Promise<readonly ProcessInfo[]> => {
  const entries = (await readdir('/proc')).filter((name) => /^\d+$/.test(name));
  const rows: ProcessInfo[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let name = entries[next++]; name !== undefined; name = entries[next++]) {
      const row = await readProcEntry(name);
      if (row !== undefined) {
        rows.push(row);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PROC_READ_CONCURRENCY, entries.length) }, worker));
  return rows.sort((a, b) => a.pid - b.pid);
};
