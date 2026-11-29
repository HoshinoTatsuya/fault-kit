import { PENDING_DNS_QUERIES } from './pending-dns-queries';
import { SPEC_TIMERS } from './spec-timers';

/**
 * Open resources of the process (timers, sockets, servers, unfinished
 * `dns.Resolver` queries — `QUERYWRAP`) as a multiset "type → how many"; timers —
 * only those set up by the spec code (`SPEC_TIMERS`). Comparing before and after is the check "the primitive
 * released everything": a hanging timer, socket or query would keep the spec process
 * alive after the run.
 */
export const activeResources = (): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const kind of process.getActiveResourcesInfo()) {
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  const timeouts = SPEC_TIMERS.refCount();
  if (timeouts > 0) {
    counts.Timeout = timeouts;
  } else {
    delete counts.Timeout;
  }
  const queries = PENDING_DNS_QUERIES.count();
  if (queries > 0) {
    counts.QUERYWRAP = queries;
  }
  return counts;
};
