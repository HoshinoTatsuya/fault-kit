import { shownValue } from '../shown-value';
import { valueText } from '../value-text';
import type { BackendFilter } from './backend-filter.type';
import { BackendTerminationError } from './backend-termination.error';
import type { PgPool } from './pg-pool.type';
import type { Queryable } from './queryable.type';
import { withOneConnection } from './with-one-connection';

/**
 * Break client connections matching a filter — like a server
 * restart, a failover or a long transaction killer. The default scope is
 * the current database (see `BackendFilter`). The connection the call goes through
 * is never touched: selection and termination go over ONE connection (for a pool —
 * one taken from it for the whole call), and it is excluded from the selection. Previously selection and
 * termination through a pool went over different connections, and the call terminated itself (57P01).
 *
 * Returns the pids of terminated connections in ascending order. Each one is terminated FOR
 * REAL: `pg_terminate_backend(pid, waitMs)` waits for the process to exit (Postgres
 * 14+), so the next step of the spec will no longer see it alive. Termination goes
 * one connection per query: a server refusal on one (no permissions, 42501) or
 * one that did not exit within `waitMs` gives `BackendTerminationError` with the list of those already terminated,
 * not a lost result. An empty filter is a refusal: "terminate everyone" must be
 * written explicitly, as a condition.
 *
 * Permissions. A role without `pg_read_all_stats` sees other connections in
 * `pg_stat_activity` without a type and a state (`backend_type` and `state` are empty).
 * Selecting by a single "client" type would silently throw them out, and an empty list
 * would read as "there was nobody to terminate". That is why hidden connections
 * matching the visible conditions also go for termination — and the server answers
 * with a permission refusal (42501) if the role is not allowed to terminate them; and a filter by `state`,
 * which cannot be checked for hidden ones, with such connections is a refusal with
 * an explanation. Hidden replication processes (walsender, including
 * a logical one — it has a role) do not count as client ones: their pids
 * `pg_stat_replication` shows to any role, and the selection does not depend on the caller's
 * permissions. Without a role (`usename` is empty) — server background processes.
 *
 * An explicit `pid` of a connection from another database without `database`/`anyDatabase` is
 * a refusal, not an empty list: "not terminated because it is in another database" would otherwise
 * be indistinguishable from "already dead". A server older than 15 is a refusal (supported are
 * Postgres 15–18).
 */
export const terminateBackends = async (
  connection: Queryable | PgPool,
  filter: BackendFilter,
  options: { readonly waitMs?: number } = {},
): Promise<readonly number[]> => {
  const conditions = [filter.pid, filter.applicationName, filter.user, filter.database, filter.state];
  if (conditions.every((condition) => condition === undefined)) {
    throw new TypeError('the connection filter is empty: set pid, applicationName, user, database or state');
  }
  for (const [field, value] of Object.entries({
    applicationName: filter.applicationName,
    user: filter.user,
    database: filter.database,
    state: filter.state,
  })) {
    if (value !== undefined && (typeof value !== 'string' || value === '')) {
      // An empty string is not a condition: applicationName '' would match all connections without a name.
      throw new TypeError(`${field} must be a non-empty string, got ${shownValue(value)}`);
    }
  }
  if (filter.anyDatabase === true && filter.database !== undefined) {
    throw new TypeError('database and anyDatabase together contradict each other');
  }
  const waitMs = options.waitMs ?? 5000;
  if (!Number.isSafeInteger(waitMs) || waitMs < 1) {
    throw new RangeError(`waitMs must be a positive integer number of ms, got ${valueText(waitMs)}`);
  }
  const pids =
    filter.pid === undefined
      ? null
      : typeof filter.pid === 'number'
        ? [filter.pid]
        : // Not a list from JavaScript bypassing the types (BigInt, a string) — an empty set, that is, a refusal below with a text, not "is not iterable".
          typeof filter.pid === 'object' &&
            filter.pid !== null &&
            typeof (filter.pid as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function'
          ? [...filter.pid]
          : [];
  if (pids !== null && (pids.length === 0 || !pids.every((pid) => Number.isSafeInteger(pid) && pid >= 1))) {
    throw new TypeError(
      `connection pids must be a non-empty list of positive integers, got ${shownValue(filter.pid)}`,
    );
  }
  return withOneConnection(connection, async (queryable) => {
    const version = Number(
      (
        (await queryable.query("SELECT pg_catalog.current_setting('server_version_num') AS v")).rows[0] as {
          v: string;
        }
      )?.v,
    );
    if (!(version >= 150_000)) {
      throw new Error(`terminateBackends requires Postgres 15+ (supported: 15–18), the server is ${version}`);
    }
    const candidates = (
      await queryable.query(
        `SELECT pid, backend_type IS NULL AS hidden
           FROM pg_catalog.pg_stat_activity
          WHERE pid <> pg_catalog.pg_backend_pid()
            AND (backend_type = 'client backend'
                 OR (backend_type IS NULL AND usename IS NOT NULL
                     AND pid NOT IN (SELECT pid FROM pg_catalog.pg_stat_replication WHERE pid IS NOT NULL)))
            AND ($1::int[] IS NULL OR pid = ANY($1::int[]))
            AND ($2::text IS NULL OR application_name = $2)
            AND ($3::text IS NULL OR usename = $3)
            AND ($6::boolean OR datname = coalesce($4::text, pg_catalog.current_database()))
            AND ($5::text IS NULL OR state = $5 OR backend_type IS NULL)
          ORDER BY pid`,
        [
          pids,
          filter.applicationName ?? null,
          filter.user ?? null,
          filter.database ?? null,
          filter.state ?? null,
          filter.anyDatabase === true,
        ],
      )
    ).rows as ReadonlyArray<{ pid: number; hidden: boolean }>;
    if (pids !== null && filter.anyDatabase !== true) {
      const found = new Set(candidates.map((row) => row.pid));
      const elsewhere = (
        await queryable.query(
          `SELECT pid, datname FROM pg_catalog.pg_stat_activity
            WHERE pid = ANY($1::int[]) AND datname IS DISTINCT FROM coalesce($2::text, pg_catalog.current_database())
            ORDER BY pid`,
          [pids.filter((pid) => !found.has(pid)), filter.database ?? null],
        )
      ).rows as ReadonlyArray<{ pid: number; datname: string | null }>;
      if (elsewhere.length > 0) {
        throw new TypeError(
          `connections ${elsewhere.map((row) => `${row.pid} (database ${row.datname ?? 'none'})`).join(', ')} are outside the scope of the call: ` +
            'set database or anyDatabase — otherwise "not terminated" is indistinguishable from "already dead"',
        );
      }
    }
    const hidden = candidates.filter((row) => row.hidden).map((row) => row.pid);
    if (filter.state !== undefined && hidden.length > 0) {
      throw new Error(
        `the role does not see the state of connections ${hidden.join(', ')}: a filter by state would silently skip them — ` +
          'the pg_read_all_stats role is required (or a filter without state)',
      );
    }
    const terminated: number[] = [];
    const survived: number[] = [];
    for (const { pid } of candidates) {
      let done: boolean;
      try {
        const { rows } = await queryable.query(
          'SELECT pg_catalog.pg_terminate_backend($1, $2::bigint) AS done',
          [pid, waitMs],
        );
        done = (rows[0] as { done: boolean } | undefined)?.done === true;
      } catch (error) {
        // A refusal of the caller's connection — any value (null, without a prototype): the text does not throw.
        const raw = (error as { code?: unknown } | null | undefined)?.code;
        const code = typeof raw === 'string' ? raw : undefined;
        throw new BackendTerminationError(
          `the server refused to terminate connection ${pid} (${code ?? 'no code'}): ${error instanceof Error ? error.message : valueText(error)}; already terminated: [${terminated.join(', ')}]`,
          Object.freeze([...terminated]),
          Object.freeze([pid]),
          code,
          { cause: error },
        );
      }
      if (done) {
        terminated.push(pid);
        continue;
      }
      // Not terminated: it exited by itself between selection and termination (then it is simply not in the list) or did not make it within waitMs.
      const { rows } = await queryable.query(
        'SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_stat_activity WHERE pid = $1) AS alive',
        [pid],
      );
      if ((rows[0] as { alive: boolean } | undefined)?.alive === true) {
        survived.push(pid);
      }
    }
    if (survived.length > 0) {
      throw new BackendTerminationError(
        `connections did not finish within ${waitMs} ms: ${survived.join(', ')}; terminated: [${terminated.join(', ')}]`,
        Object.freeze([...terminated]),
        Object.freeze(survived),
        undefined,
      );
    }
    return Object.freeze(terminated);
  });
};
