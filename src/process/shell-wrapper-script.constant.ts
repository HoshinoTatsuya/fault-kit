/**
 * The body of `sh -c`: run the command and exit with its code AFTER it. The command is not
 * the last one, so the shell does not replace itself with it (the `exec` optimisation of
 * the last command is done by both bash and dash) — a separate process stays between the starter and the command,
 * as with a wrapper script, `npm run` or `sh -c`
 * in a CI config. A signal sent only to the shell does not touch the command.
 */
export const SHELL_WRAPPER_SCRIPT = '"$0" "$@"; status=$?; exit "$status"';
