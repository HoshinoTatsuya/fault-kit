import { createHook } from 'node:async_hooks';

/**
 * Unfinished `dns.Resolver` queries (c-ares, the `QUERYWRAP` type) of the spec process.
 * `process.getActiveResourcesInfo()` does not show them (c-ares sockets are not
 * Node resources), and they hold the process until the resolver's ceiling: a query to
 * a silent server with `timeout: 120_000` held the jest worker after the file, and
 * jest removed it by force ("worker process has failed to exit gracefully").
 * A query lives from creation to an answer, a refusal or `resolver.cancel()`.
 * Queries created AFTER the module is loaded are counted (the hook is set on
 * import): the spec imports it before it sets up resolvers, and a query
 * set up before the import is not its own (as with `SPEC_TIMERS`).
 */
export const PENDING_DNS_QUERIES: { count(): number } = ((): { count(): number } => {
  const live = new Set<number>();
  createHook({
    init(asyncId, type) {
      if (type === 'QUERYWRAP') {
        live.add(asyncId);
      }
    },
    destroy(asyncId) {
      live.delete(asyncId);
    },
  }).enable();
  return { count: () => live.size };
})();
