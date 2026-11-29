import { isZombie } from './is-zombie';
import { listProcesses } from './list-processes';
import type { ProcessInfo } from './process-info.type';

/**
 * What stayed alive of a process after it ended: the members of its process
 * group (pgid = pid; a process started with `detached: true` has its own group —
 * that is how `spawnBehindShell` starts it) and the processes from the
 * `tracked` snapshot (`descendantsOf`, taken while the tree was running) that
 * are still alive — the same pid and the same start time.
 *
 * The group alone is a trap: a descendant that went into its own session (`detached: true`
 * at the runner that starts it) leaves the group, and an orphan among CORRECT-
 * looking "zero orphans" is not visible. The snapshot covers this; without the snapshot
 * the result is a lower bound. Zombies do not count: they no longer work.
 *
 * `exited: true` — the process `pid` has definitely ended and been reaped. Then the number of its
 * group may have become empty and gone to a foreign leader (and that one may have exited, leaving
 * its members): nobody is counted by the group, only by the `tracked` snapshot.
 * `exited` as a function — it is asked after the table read too: a reap in the middle of an
 * asynchronous read frees the group number, and a flag taken before it is stale.
 * `exited: true` without a snapshot is a refusal: the answer "no orphans" would not be a check
 * but an empty selection. The limits of precision are in README.ru.md (the section on what the
 * orphan search cannot distinguish).
 */
export const orphansOf = async (
  pid: number,
  options: {
    readonly tracked?: readonly ProcessInfo[];
    readonly exited?: boolean | (() => boolean);
  } = {},
): Promise<readonly ProcessInfo[]> => {
  const refuse = (): never => {
    throw new TypeError(
      `process ${pid} is reaped, there is no snapshot: members of its former group cannot be told from others — ` +
        'take descendantsOf while it is running and pass it in tracked',
    );
  };
  const exited = (): boolean =>
    typeof options.exited === 'function' ? options.exited() : options.exited === true;
  const untracked = (options.tracked ?? []).length === 0;
  if (exited() && untracked) {
    refuse();
  }
  const table = await listProcesses();
  // The `exited` function is asked AFTER the table read too (in the same tick as the selection):
  // a process reaped in the middle of the read freed the group number.
  const groupIsOurs = !exited();
  if (!groupIsOurs && untracked) {
    refuse();
  }
  const alive = table.filter((info) => !isZombie(info));
  const found = new Map<number, ProcessInfo>();
  for (const info of alive) {
    if (groupIsOurs && info.pgid === pid && info.pid !== pid) {
      found.set(info.pid, info);
    }
  }
  for (const known of options.tracked ?? []) {
    const current = alive.find((info) => info.pid === known.pid && info.startedAt === known.startedAt);
    if (current !== undefined && current.pid !== pid) {
      found.set(current.pid, current);
    }
  }
  return Object.freeze([...found.values()].sort((a, b) => a.pid - b.pid));
};
