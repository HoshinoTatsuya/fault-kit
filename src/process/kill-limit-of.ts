import { valueText } from '../value-text';

/**
 * `killLimit` from the options → a number; an invalid value is a RangeError with a text.
 * Called BEFORE the shell starts (`spawnBehindShell`): a refusal after `spawn`
 * would leave a live shell with a command the caller has no reference to.
 */
export function killLimitOf(value: unknown): number {
  // Not set — 64 one-by-one SIGKILLs during cleanup.
  const limit = value ?? 64;
  if (!Number.isSafeInteger(limit) || (limit as number) < 0) {
    throw new RangeError(`killLimit must be a non-negative integer, got ${valueText(limit)}`);
  }
  return limit as number;
}
