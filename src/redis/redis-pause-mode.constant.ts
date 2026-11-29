import { deepFreeze } from '../deep-freeze';

/**
 * The `CLIENT PAUSE` mode (Redis 6.2+).
 * - `all` — all commands of all clients stop, including the one that set
 *   the pause: it cannot be lifted early (`CLIENT UNPAUSE` waits for the end too).
 * - `write` — writes stop, reads and `CLIENT UNPAUSE` go through. Commands
 *   that MAY write stop too: `EVAL`/`EVALSHA` of any script without the
 *   `no-writes` flag, `PUBLISH`, `PFCOUNT`; key expiry and eviction are
 *   stopped too — a key with an expired TTL is invisible to reads but not deleted
 *   (it takes memory, it is counted in `DBSIZE`) until the pause is lifted.
 */
export const REDIS_PAUSE_MODE = deepFreeze({ all: 'ALL', write: 'WRITE' } as const);
