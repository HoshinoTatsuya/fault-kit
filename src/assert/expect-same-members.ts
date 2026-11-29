import { inspect } from 'node:util';

import { FaultAssertionError } from './fault-assertion.error';
import { membersDiff } from './members-diff';

/**
 * The sets match as multisets (see `membersDiff`); otherwise — a refusal with
 * the difference. The refusal text uses `util.inspect`: `JSON.stringify` failed on
 * `BigInt` and printed `Error` and `Map` as `{}`.
 */
export const expectSameMembers = <T>(
  actual: Iterable<T>,
  expected: Iterable<T>,
  key?: (item: T) => string,
): void => {
  const diff = membersDiff(actual, expected, key);
  if (diff.missing.length > 0 || diff.unexpected.length > 0) {
    const show = (items: readonly T[]): string =>
      inspect(items, { depth: 4, breakLength: Number.POSITIVE_INFINITY });
    throw new FaultAssertionError(
      `the sets do not match: missing ${show(diff.missing)}, unexpected ${show(diff.unexpected)}`,
    );
  }
};
