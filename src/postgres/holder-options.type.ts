import type { HolderBaseOptions } from './holder-base-options.type';

/**
 * Options of holders without a table lock (`holdSnapshot`,
 * `idleInTransaction`). `lockTimeoutMs` and `only` are a type error here (and
 * a `TypeError` at runtime): the options of a lock holder (`LockHoldOptions`)
 * are not passed here to be silently ignored.
 */
export interface HolderOptions extends HolderBaseOptions {
  readonly lockTimeoutMs?: never;
  readonly only?: never;
}
