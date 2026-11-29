import { isZombie } from './is-zombie';
import type { ProcessInfo } from './process-info.type';

/**
 * Descendants of `pid` by the table (by the parent chain, transitively), without the
 * process itself and without zombies. A pure function over one table: the snapshot of descendants and
 * group members is taken from ONE table read.
 */
export const descendantsIn = (table: readonly ProcessInfo[], pid: number): readonly ProcessInfo[] => {
  const alive = table.filter((info) => !isZombie(info));
  const found: ProcessInfo[] = [];
  const parents = new Set([pid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const info of alive) {
      if (parents.has(info.ppid) && !parents.has(info.pid)) {
        parents.add(info.pid);
        found.push(info);
        grew = true;
      }
    }
  }
  return Object.freeze(found);
};
