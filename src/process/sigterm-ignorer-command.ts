import { SIGTERM_IGNORER_SCRIPT } from './sigterm-ignorer-script.constant';

/**
 * The command "a process ignoring SIGTERM" — to substitute for the real
 * program behind the runner under test (or behind `spawnBehindShell`). The same Node
 * that runs the spec.
 */
export const sigtermIgnorerCommand = (): { readonly command: string; readonly args: readonly string[] } =>
  Object.freeze({ command: process.execPath, args: Object.freeze(['-e', SIGTERM_IGNORER_SCRIPT]) });
