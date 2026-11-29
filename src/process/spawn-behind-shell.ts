import { spawn } from 'node:child_process';
import { killLimitOf } from './kill-limit-of';
import { ShellWrappedProcess } from './shell-wrapped-process';
import { SHELL_WRAPPER_SCRIPT } from './shell-wrapper-script.constant';
import type { SpawnBehindShellOptions } from './spawn-behind-shell-options.type';
import { UnsupportedPlatformError } from './unsupported-platform.error';

/**
 * Run `command args…` behind `/bin/sh` WITHOUT exec: the shell stays a separate
 * parent process. This is the form in which any starter that
 * sends a signal only to its direct child breeds orphans: `"test": "./scripts/test.sh"`,
 * `sh -c`, a package manager. Arguments are passed positionally, without
 * interpolation into the script text — there is nothing to escape.
 *
 * The shell is started as the leader of a new process group (`detached`), so that
 * both the runner under test and the cleanup can address the whole group.
 */
export const spawnBehindShell = (
  command: string,
  args: readonly string[] = [],
  options: SpawnBehindShellOptions = {},
): ShellWrappedProcess => {
  if (process.platform === 'win32') {
    throw new UnsupportedPlatformError(process.platform);
  }
  // Before spawn: a refusal after the start would leave the shell with the command alive without a reference to it.
  const killLimit = killLimitOf(options.killLimit);
  const shell = spawn('/bin/sh', ['-c', SHELL_WRAPPER_SCRIPT, command, ...args], {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdio: options.stdio ?? 'ignore',
    detached: true,
  });
  return new ShellWrappedProcess(shell, { killLimit });
};
