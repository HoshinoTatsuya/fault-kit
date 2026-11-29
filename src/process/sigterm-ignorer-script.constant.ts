/**
 * A program that does not exit on SIGTERM: it prints `ready <pid>` when
 * the handler is already installed (a signal before that would kill it by default), and
 * `term <pid>` on each SIGTERM. It lives until SIGKILL.
 */
export const SIGTERM_IGNORER_SCRIPT = [
  "process.on('SIGTERM', () => process.stdout.write('term ' + process.pid + '\\n'));",
  'setInterval(() => undefined, 1 << 30);',
  "process.stdout.write('ready ' + process.pid + '\\n');",
].join(' ');
