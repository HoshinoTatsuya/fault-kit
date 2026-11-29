import { randomBytes } from 'node:crypto';

import { Client } from 'pg';
import { dropDatabase } from './drop-database';
import { pgTarget } from './pg-target';

/**
 * A database of its own per spec file. The VACUUM horizon of ordinary tables is computed by
 * the connections of THIS database, so a snapshot holder of a neighbouring spec (jest
 * workers run in parallel) changes neither VACUUM nor `horizonAge` here.
 * `drop()` (and `await using`) is `DROP DATABASE … WITH (FORCE)`, Postgres 13+:
 * a forgotten connection will not leave the database behind.
 */
export const freshDatabase = async (): Promise<{
  url: string;
  drop(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
}> => {
  const { url } = pgTarget();
  const name = `fault_kit_${randomBytes(6).toString('hex')}`;
  const admin = new Client({ connectionString: url });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  const own = new URL(url);
  own.pathname = `/${name}`;
  const drop = async (): Promise<void> => {
    const cleaner = new Client({ connectionString: url });
    await cleaner.connect();
    try {
      await dropDatabase(cleaner, name);
    } finally {
      await cleaner.end();
    }
  };
  return { url: own.toString(), drop, [Symbol.asyncDispose]: drop };
};
