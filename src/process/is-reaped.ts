import type { ChildProcess } from 'node:child_process';

/**
 * Node has already reaped the process exit code (`waitpid`), that is, its pid
 * is free and may go to another process. While it is not reaped, the pid
 * is reserved for it (alive or a zombie) — and its group number too: a signal
 * by them reaches it, not a foreign process. Checked synchronously right
 * before the signal: between the check and `kill()` in the same tick Node cannot
 * reap the code.
 */
export const isReaped = (child: ChildProcess): boolean =>
  child.exitCode !== null || child.signalCode !== null;
