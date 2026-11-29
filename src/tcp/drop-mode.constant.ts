import { deepFreeze } from '../deep-freeze';

/**
 * How `FaultProxy.drop()` breaks the current connections: `reset` — RST (the client sees
 * ECONNRESET, as when a node crashes or a balancer state is reset),
 * `close` — FIN (the server closed the connection normally).
 */
export const DROP_MODE = deepFreeze({ reset: 'reset', close: 'close' } as const);
