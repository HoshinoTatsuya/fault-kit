import { descendantsIn } from './descendants-in';
import { listProcesses } from './list-processes';
import type { ProcessInfo } from './process-info.type';

/**
 * Live descendants of a process at this moment (by the parent chain, transitively),
 * without the process itself. A snapshot: a descendant that went into its own session (`setsid`,
 * `detached: true`) cannot be found by the group later — it is found by this snapshot
 * (`orphansOf(pid, { tracked })`).
 */
export const descendantsOf = async (pid: number): Promise<readonly ProcessInfo[]> =>
  descendantsIn(await listProcesses(), pid);
