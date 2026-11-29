import type { ChildProcess } from 'node:child_process';

/**
 * The registry of unfinished processes on the real Node process — one for all
 * copies of the module (the jest module registry per spec file, two versions of the package in
 * a monorepo): the exit and signal listeners are set up exactly once.
 */
export interface ExitGuardRegistry {
  readonly live: Map<ChildProcess, () => void>;
}
