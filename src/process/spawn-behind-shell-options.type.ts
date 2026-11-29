import type { StdioOptions } from 'node:child_process';

/**
 * Launch options. stdio defaults to `ignore`: an unread pipe
 * would stop the writer. `killLimit` is the ceiling of one-by-one SIGKILLs in
 * `close()` (64 by default): more — a refusal without signals.
 */
export interface SpawnBehindShellOptions {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly stdio?: StdioOptions;
  readonly killLimit?: number;
}
