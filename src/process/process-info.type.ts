/**
 * A process from the process table. `startedAt` is a mark of the start moment (the format
 * depends on the platform): together with `pid` it tells the process from another one
 * that got the same pid later. `state` starts with `Z` for a zombie — finished,
 * not reaped by the parent.
 */
export interface ProcessInfo {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid: number;
  readonly state: string;
  readonly startedAt: string;
  readonly command: string;
}
