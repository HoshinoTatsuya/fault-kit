import { listProcesses } from './list-processes';
import type { ProcessInfo } from './process-info.type';

/** A process by pid or `undefined` if there is none. A zombie is returned (see `ProcessInfo.state`). */
export const processInfoOf = async (pid: number): Promise<ProcessInfo | undefined> =>
  (await listProcesses()).find((info) => info.pid === pid);
