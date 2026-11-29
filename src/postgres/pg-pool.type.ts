import type { Queryable } from './queryable.type';

/**
 * A `pg.Pool`: with it selection and termination would go over DIFFERENT connections, so
 * `terminateBackends` takes one connection from the pool for the whole call.
 * Recognised by `connect()` and the `totalCount` counter.
 */
export interface PgPool {
  readonly totalCount: number;
  connect(): Promise<Queryable & { release(error?: Error | boolean): void }>;
}
