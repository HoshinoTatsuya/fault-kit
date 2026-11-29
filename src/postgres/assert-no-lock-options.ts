import { valueText } from '../value-text';

/**
 * A holder without a table lock (`holdSnapshot`, `idleInTransaction`) does not
 * take `lockTimeoutMs` and `only`: a silently ignored option looks
 * effective. A refusal — also for callers from JavaScript, bypassing the types.
 */
export const assertNoLockOptions = (options: object, holder: string): void => {
  if (typeof options !== 'object' || options === null) {
    throw new TypeError(`the ${holder} options must be an object, got ${valueText(options)}`);
  }
  for (const name of ['lockTimeoutMs', 'only']) {
    if ((options as Record<string, unknown>)[name] !== undefined) {
      throw new TypeError(`${name} has no effect on ${holder}: the holder does not lock the table`);
    }
  }
};
