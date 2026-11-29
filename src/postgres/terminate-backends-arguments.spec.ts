import { terminateBackends } from './terminate-backends';

/**
 * An invalid filter from JavaScript bypassing the types is a refusal with a text BEFORE calling the
 * server. Previously a BigInt and a cycle broke the refusal string itself (JSON.stringify), and
 * a `pid` that is neither a number nor a list broke the spread `[...pid]` ("is not iterable").
 * The connection is a fake: the check does not get to it.
 */
describe('terminateBackends: the refusal text of an invalid filter', () => {
  const connection = {} as never;
  const cyclic = (): unknown => {
    const value: Record<string, unknown> = {};
    value.self = value;
    return value;
  };
  // JSON.stringify throws on a cycle, String() on a value without a prototype: both fallback paths at once.
  const cyclicBare = (): unknown => {
    const value = Object.create(null) as Record<string, unknown>;
    value.self = value;
    return value;
  };

  it.each([
    ['state', 'BigInt', (): unknown => BigInt(1), '1'],
    ['applicationName', 'a cycle', cyclic, '[object Object]'],
    ['user', 'a cycle without a prototype', cyclicBare, '[object Object]'],
  ])('%s: %s — a TypeError with a text', async (field, _label, make, text) => {
    await expect(terminateBackends(connection, { [field]: make() } as never)).rejects.toThrow(
      new TypeError(`${field} must be a non-empty string, got ${text}`),
    );
  });

  it.each([
    ['BigInt', (): unknown => BigInt(5), '5'],
    ['a list with a BigInt', (): unknown => [BigInt(5)], '5'],
    ['a string', (): unknown => '42', '"42"'],
    ['an empty list (control: the previous text)', (): unknown => [], '[]'],
  ])('pid: %s — a TypeError with a text', async (_label, make, text) => {
    await expect(terminateBackends(connection, { pid: make() } as never)).rejects.toThrow(
      new TypeError(`connection pids must be a non-empty list of positive integers, got ${text}`),
    );
  });
});
