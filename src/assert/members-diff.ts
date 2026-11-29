import type { MembersDiff } from './members-diff.type';
import { membersDiffByEquality } from './members-diff-by-equality';
import { membersDiffByKey } from './members-diff-by-key';

/**
 * Compare sets as MULTISETS: the order does not matter, the multiplicity does.
 * Concurrent deliveries arrive in any order, and comparing arrays
 * goes red on correct code; comparing sets without multiplicity, on the contrary,
 * lets a double delivery through.
 *
 * Without `key` elements are compared with `util.isDeepStrictEqual` (the same algorithm
 * as `assert.deepStrictEqual`): the order of object keys does not matter, `NaN`
 * equals `NaN` and does not equal `null`, for `Error` the name and the message are compared, for
 * `Map`/`Set` — the contents, `BigInt` is allowed. The old `JSON.stringify` key
 * considered different `Error`s and `Map`s equal, and `NaN` equal to `null`. The comparison
 * is pairwise: O(n·m) — for spec sets that is fractions of a second; for thousands of elements
 * set `key` (a string), then the comparison goes by buckets.
 */
export const membersDiff = <T>(
  actual: Iterable<T>,
  expected: Iterable<T>,
  key?: (item: T) => string,
): MembersDiff<T> =>
  key === undefined ? membersDiffByEquality(actual, expected) : membersDiffByKey(actual, expected, key);
