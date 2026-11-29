import { Client, type ClientConfig } from 'pg';

import { holderTimeoutMs } from './holder-timeout-ms';
import type { PgConnection } from './pg-connection.type';

/**
 * An open transaction on a separate connection that is held until the spec
 * releases it. The connection is its own, not from the caller's pool: the holder is another
 * database client, as in the failure it imitates.
 *
 * `pid` and `applicationName` are what the SERVER sees: both are read inside
 * the holder's transaction by the last query (behind a pooler in transaction mode
 * a query before BEGIN would land on another server process), the name is set with
 * `set_config(…, true)` — locally in the transaction, neighbours on the pooler do not
 * get it.
 *
 * `release()` is ROLLBACK and closing the connection; it resolves when the server
 * has confirmed the rollback, that is, the horizon and the locks have already been
 * released by then (closing the socket without a rollback is not enough: the server notices the break
 * later, and the next step of the spec would see the holder still alive). A repeated call gives
 * the same result. Did not make it within `timeoutMs` (the holder behind a frozen
 * proxy) — the connection is broken, a refusal: the rollback is not confirmed. A connection
 * broken by the server (`terminateBackends`,
 * `idle_in_transaction_session_timeout`) does not crash the process: the error is visible in
 * `lostWith`, `release()` simply closes it.
 */
export class HeldTransaction implements AsyncDisposable {
  private _lostWith: Error | undefined;
  private _released: Promise<void> | undefined;
  private readonly _lost: Promise<Error>;
  private _notLost: (error: Error) => void = () => undefined;

  private constructor(
    private readonly _client: Client,
    public readonly pid: number,
    public readonly applicationName: string,
    /** The transaction id, if one was assigned (`holdWriter`); for a holder without a write — `undefined`. */
    public readonly xid: string | undefined,
    private readonly _timeoutMs: number,
  ) {
    this._lost = new Promise<Error>((resolve, reject) => {
      this._notLost = reject;
      const lose = (error: Error): void => {
        // An error or a close during our own release() is not a break by the server.
        if (this._released === undefined) {
          this._lostWith ??= error;
          resolve(error);
        }
      };
      // pg itself turns a close without ErrorResponse (a FIN of the server or a balancer) into an 'error'
      // "Connection terminated unexpectedly" — this is checked by a spec, a second subscription is not needed.
      _client.on('error', lose);
    });
    this._lost.catch(() => undefined);
  }

  /**
   * Open a connection, begin a transaction `begin`, set the application name and
   * run `statements` in order; a refusal of any step or the `timeoutMs`
   * ceiling — the connection is closed (or broken), the refusal propagates. The name:
   * the explicit `applicationName.explicit`, otherwise what the server got from
   * the connection settings, otherwise `applicationName.fallback`.
   */
  public static async open(
    connection: PgConnection,
    applicationName: { readonly explicit: string | undefined; readonly fallback: string },
    begin: string,
    statements: readonly string[],
    timeoutMs?: number,
  ): Promise<HeldTransaction> {
    const ceiling = holderTimeoutMs(timeoutMs);
    const base: ClientConfig = typeof connection === 'string' ? { connectionString: connection } : connection;
    const client = new Client(base);
    client.on('error', () => undefined);
    const opening = (async () => {
      await client.connect();
      await client.query(begin);
      await client.query(
        "SELECT pg_catalog.set_config('application_name', coalesce($1::text, nullif(pg_catalog.current_setting('application_name'), ''), $2::text), true)",
        [applicationName.explicit ?? null, applicationName.fallback],
      );
      for (const statement of statements) {
        await client.query(statement);
      }
      const { rows } = await client.query<{ pid: number; name: string; xid: string | null }>(
        "SELECT pg_catalog.pg_backend_pid() AS pid, pg_catalog.current_setting('application_name') AS name, pg_catalog.pg_current_xact_id_if_assigned()::text AS xid",
      );
      const row = rows[0];
      if (row === undefined) {
        throw new Error('pg_backend_pid() did not return a row');
      }
      return new HeldTransaction(client, row.pid, row.name, row.xid ?? undefined, ceiling);
    })();
    try {
      return await HeldTransaction._within(
        opening,
        ceiling,
        client,
        `the holder did not open within ${ceiling} ms`,
      );
    } catch (error) {
      await HeldTransaction._within(client.end(), ceiling, client, 'close').catch(() => undefined);
      throw error;
    }
  }

  /** The error with which the server broke the holder's connection; `undefined` — the connection is alive. */
  public get lostWith(): Error | undefined {
    return this._lostWith;
  }

  /**
   * The event "the server broke the holder's connection" (with an error or a close without
   * ErrorResponse) — for assertions like "the idle transaction timeout
   * fired" without polling. The holder released by `release()` without a break is
   * a refusal, not an eternal wait: a close on our initiative is not a break.
   */
  public whenLost(): Promise<Error> {
    return this._lost;
  }

  public release(): Promise<void> {
    this._released ??= HeldTransaction._within(
      (async () => {
        if (this._lostWith === undefined) {
          await this._client.query('ROLLBACK').catch(() => undefined);
        }
        await this._client.end().catch(() => undefined);
        this._notLost(new Error(`holder ${this.pid} was released: there was no break`));
      })(),
      this._timeoutMs,
      this._client,
      `the rollback of holder ${this.pid} was not confirmed within ${this._timeoutMs} ms: the connection is broken`,
    );
    return this._released;
  }

  public [Symbol.asyncDispose](): Promise<void> {
    return this.release();
  }

  /** Work under a ceiling: if it did not make it, the connection socket is broken (otherwise `end()` would wait forever), a refusal with `message`. */
  private static _within<T>(work: Promise<T>, ms: number, client: Client, message: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const ceiling = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        (
          client as unknown as { connection?: { stream?: { destroy(): void } } }
        ).connection?.stream?.destroy();
        reject(new Error(message));
      }, ms);
    });
    work.catch(() => undefined);
    return Promise.race([work, ceiling]).finally(() => clearTimeout(timer));
  }
}
