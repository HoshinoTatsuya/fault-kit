import { requiredEnv } from './required-env';

/** The test Postgres address from PG_TEST_URL and its host/port — for the proxy. */
export const pgTarget = (): { url: string; host: string; port: number } => {
  const url = requiredEnv('PG_TEST_URL');
  const parsed = new URL(url);
  return { url, host: parsed.hostname.replace(/^\[(.*)\]$/, '$1'), port: Number(parsed.port || 5432) };
};
