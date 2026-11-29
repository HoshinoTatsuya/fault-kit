import type { PgPool } from './pg-pool.type';
import type { Queryable } from './queryable.type';

/**
 * Run work on ONE connection: for a pool — one taken from it for the whole
 * work, for a connection (`Client`, `PoolClient`) — on it itself.
 */
export const withOneConnection = async <T>(
  connection: Queryable | PgPool,
  work: (queryable: Queryable) => Promise<T>,
): Promise<T> => {
  if ('totalCount' in connection && typeof connection.connect === 'function') {
    const client = await connection.connect();
    try {
      return await work(client);
    } finally {
      client.release();
    }
  }
  return work(connection as Queryable);
};
