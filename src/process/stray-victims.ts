import { ancestorsOf } from './ancestors-of';
import { isZombie } from './is-zombie';
import type { ProcessInfo } from './process-info.type';
import { sameProcess } from './same-process';

/**
 * Whom the `ShellWrappedProcess.close()` cleanup may finish off one by one —
 * a re-check against a FRESH table taken right before the signals:
 * - a live member of the group `group`, except the shell itself, — only while the shell
 *   is NOT reaped (`shellReaped: false`): then the group number is reserved for
 *   it. After the reap the group may have become empty, the number may have gone to a foreign
 *   leader, and that one may have exited, leaving its members alive: "there is no process with the group
 *   number in the table" does not prove the group is ours. That is why after
 *   the reap nobody is selected by the group; group members get into `known`
 *   by a snapshot taken BEFORE the reap;
 * - a live process that matches one seen earlier (`known`) by pid, start
 *   time and command.
 *
 * A selection that touches the spec process itself or its ancestors is a sign of a selection
 * defect (a descendant of the shell cannot be an ancestor of whoever started it):
 * a refusal without a single signal. More victims than `limit` — a refusal too: a broken
 * process table or a filter that widened the selection must not turn
 * into a SIGKILL to a hundred foreign processes.
 */
export const strayVictims = (
  table: readonly ProcessInfo[],
  scope: {
    readonly group: number;
    readonly shellReaped: boolean;
    readonly known: readonly ProcessInfo[];
    readonly limit: number;
  },
): readonly ProcessInfo[] => {
  const { group, known, limit } = scope;
  const groupIsOurs = !scope.shellReaped;
  const victims = table.filter(
    (info) =>
      !isZombie(info) &&
      info.pid !== group &&
      ((groupIsOurs && info.pgid === group) || known.some((seen) => sameProcess(seen, info))),
  );
  const protectedPids = ancestorsOf(process.pid, table);
  const forbidden = victims.filter((info) => protectedPids.has(info.pid));
  if (forbidden.length > 0) {
    throw new Error(
      `the cleanup touched the spec process or its ancestors (${forbidden.map((info) => info.pid).join(', ')}): ` +
        'the selection is wrong, no signals were sent',
    );
  }
  if (victims.length > limit) {
    throw new Error(
      `the cleanup found ${victims.length} processes — more than the ceiling of ${limit}: no signals were sent ` +
        '(a broken process table or selection; if the tree really is like that — raise killLimit)',
    );
  }
  return victims;
};
