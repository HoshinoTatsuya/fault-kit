import type { ChildProcess } from 'node:child_process';

import type { ExitInfo } from './exit-info.type';

/**
 * A promise of the process exit — by 'exit', not by 'close': 'close' waits for
 * stdio to close, and it is held by a descendant that outlived the process (exactly the
 * orphan case) — and the promise would never resolve.
 */
export const exitOf = (child: ChildProcess): Promise<ExitInfo> => {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise<ExitInfo>((resolve, reject) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
    child.once('error', reject);
  });
};
