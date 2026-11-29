import type { ProcessInfo } from './process-info.type';

/** The pid of a process and all its ancestors by the table (the ppid chain up to the root or a cycle). */
export const ancestorsOf = (pid: number, table: readonly ProcessInfo[]): ReadonlySet<number> => {
  const byPid = new Map(table.map((info) => [info.pid, info]));
  const chain = new Set<number>();
  for (let current: number | undefined = pid; current !== undefined && !chain.has(current); ) {
    chain.add(current);
    current = byPid.get(current)?.ppid;
  }
  return chain;
};
