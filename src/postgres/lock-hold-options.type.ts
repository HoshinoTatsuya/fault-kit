import type { HolderBaseOptions } from './holder-base-options.type';

/**
 * Options of lock holders (`holdLock`, `holdWriter`).
 * `lockTimeoutMs` — how long to wait for the lock itself if someone else already holds
 * the table (0 — no ceiling, then the wait is bounded by `timeoutMs`);
 * when set explicitly, it must be less than `timeoutMs`. `only` — `LOCK TABLE
 * ONLY`: only the table itself, without partitions and children (by default
 * they are locked too — the same way DDL on the parent would lock them).
 * Without `lockTimeoutMs` — 5000, but no more than half of `timeoutMs` (with
 * `timeoutMs` less than 2 — without its own ceiling).
 */
export interface LockHoldOptions extends HolderBaseOptions {
  readonly lockTimeoutMs?: number;
  readonly only?: boolean;
}
