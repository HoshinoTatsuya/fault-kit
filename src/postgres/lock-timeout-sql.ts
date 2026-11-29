import { valueText } from '../value-text';

/** `SET LOCAL lock_timeout` from the holder options; 5000 ms by default. */
export const lockTimeoutSql = (lockTimeoutMs = 5000): string => {
  if (!Number.isSafeInteger(lockTimeoutMs) || lockTimeoutMs < 0) {
    throw new RangeError(
      `lockTimeoutMs must be a non-negative integer number of ms, got ${valueText(lockTimeoutMs)}`,
    );
  }
  return `SET LOCAL lock_timeout = ${lockTimeoutMs}`;
};
