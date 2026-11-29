import type { ClientConfig } from 'pg';

/** An address (a connection string) or `pg.Client` options. The holder opens ITS OWN connection with it. */
export type PgConnection = string | ClientConfig;
