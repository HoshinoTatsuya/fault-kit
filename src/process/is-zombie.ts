import type { ProcessInfo } from './process-info.type';

/** Finished, but not reaped by the parent: it is in the table, there is no work. */
export const isZombie = (info: ProcessInfo): boolean => info.state.startsWith('Z');
