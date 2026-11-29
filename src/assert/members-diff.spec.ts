import { expectSameMembers } from './expect-same-members';
import { FaultAssertionError } from './fault-assertion.error';
import { membersDiff } from './members-diff';

describe('membersDiff and expectSameMembers', () => {
  it('the order does not matter', () => {
    expect(membersDiff([3, 1, 2], [1, 2, 3])).toEqual({ missing: [], unexpected: [] });
    expect(() => expectSameMembers(['b', 'a'], ['a', 'b'])).not.toThrow();
  });

  it('multiplicity matters: a double delivery is an unexpected element', () => {
    expect(membersDiff(['job-1', 'job-1', 'job-2'], ['job-1', 'job-2'])).toEqual({
      missing: [],
      unexpected: ['job-1'],
    });
    expect(membersDiff(['job-1'], ['job-1', 'job-1'])).toEqual({ missing: ['job-1'], unexpected: [] });
  });

  it('objects are compared by content, a key can be set', () => {
    expect(membersDiff([{ id: 2 }, { id: 1 }], [{ id: 1 }, { id: 2 }])).toEqual({
      missing: [],
      unexpected: [],
    });
    expect(membersDiff([{ id: 1, at: 'x' }], [{ id: 1, at: 'y' }], (item) => String(item.id))).toEqual({
      missing: [],
      unexpected: [],
    });
    expect(membersDiff([{ id: 1, at: 'x' }], [{ id: 1, at: 'y' }])).toEqual({
      missing: [{ id: 1, at: 'y' }],
      unexpected: [{ id: 1, at: 'x' }],
    });
  });

  it('with a key multiplicity matters too: a double delivery by key is unexpected, a non-delivery is missing', () => {
    const byId = (item: { id: string }): string => item.id;
    expect(membersDiff([{ id: 'a' }, { id: 'a' }], [{ id: 'a' }], byId)).toEqual({
      missing: [],
      unexpected: [{ id: 'a' }],
    });
    expect(membersDiff([{ id: 'a' }], [{ id: 'a' }, { id: 'a' }], byId)).toEqual({
      missing: [{ id: 'a' }],
      unexpected: [],
    });
    expect(membersDiff([{ id: 'b' }], [{ id: 'a' }], byId)).toEqual({
      missing: [{ id: 'a' }],
      unexpected: [{ id: 'b' }],
    });
    expect(() => expectSameMembers(['a', 'a'], ['a'], (item) => item)).toThrow(FaultAssertionError);
    expect(() => expectSameMembers(['a', 'b'], ['b', 'a'], (item) => item)).not.toThrow();
  });

  it('a mismatch — FaultAssertionError with both sides of the difference', () => {
    expect(() => expectSameMembers([1, 4], [1, 2])).toThrow(FaultAssertionError);
    expect(() => expectSameMembers([1, 4], [1, 2])).toThrow('missing [ 2 ], unexpected [ 4 ]');
  });

  it('empty against non-empty is a difference, not "matched"', () => {
    expect(() => expectSameMembers([], ['a'])).toThrow("missing [ 'a' ]");
  });

  it('by default — deep equality: different Error and Map differ, NaN does not equal null', () => {
    expect(() => expectSameMembers([new Error('a')], [new Error('b')])).toThrow(FaultAssertionError);
    expect(() => expectSameMembers([new Map([[1, 2]])], [new Map([[3, 4]])])).toThrow(FaultAssertionError);
    expect(() => expectSameMembers([Number.NaN], [null])).toThrow(FaultAssertionError);
    expect(() => expectSameMembers([new Error('a')], [new Error('a')])).not.toThrow();
    expect(() => expectSameMembers([Number.NaN], [Number.NaN])).not.toThrow();
  });

  it('the order of object keys does not matter; BigInt is allowed in the refusal text too', () => {
    expect(() => expectSameMembers([{ a: 1, b: 2 }], [{ b: 2, a: 1 }])).not.toThrow();
    expect(() => expectSameMembers([1n], [1n])).not.toThrow();
    expect(() => expectSameMembers([1n], [2n])).toThrow('missing [ 2n ], unexpected [ 1n ]');
  });

  it('only missing ones (no unexpected ones) is a difference too; only unexpected ones — too', () => {
    expect(() => expectSameMembers(['a'], ['a', 'b'])).toThrow("missing [ 'b' ], unexpected []");
    expect(() => expectSameMembers(['a', 'b'], ['a'])).toThrow("missing [], unexpected [ 'b' ]");
  });

  it('a match without a key removes exactly one equal element: multiplicity matters', () => {
    expect(membersDiff([{ id: 1 }, { id: 1 }], [{ id: 1 }])).toEqual({
      missing: [],
      unexpected: [{ id: 1 }],
    });
    expect(membersDiff([{ id: 1 }], [{ id: 1 }, { id: 1 }])).toEqual({
      missing: [{ id: 1 }],
      unexpected: [],
    });
  });

  /**
   * The key bucket is appended in place: a copy of the bucket per element
   * (`[...bucket, element]`) gave a square in the number of elements with one
   * key. The number of copies is counted by array iterations (spread iterates
   * with an iterator), not by clocks: 1000 elements — previously 1000 iterations.
   */
  it('with a key: elements with one key do not copy the bucket per element', () => {
    const many = Array.from({ length: 1000 }, (_, index) => ({ id: 'same', index }));
    const expected = [...many, { id: 'other', index: -1 }];
    const iterate = Array.prototype[Symbol.iterator];
    let walks = 0;
    Array.prototype[Symbol.iterator] = function (this: unknown[]) {
      walks += 1;
      return iterate.call(this);
    } as typeof iterate;
    let diff: ReturnType<typeof membersDiff<{ id: string; index: number }>>;
    try {
      diff = membersDiff(many, expected, (item) => item.id);
    } finally {
      Array.prototype[Symbol.iterator] = iterate;
    }
    expect([diff.missing.length, diff.unexpected.length]).toEqual([1, 0]);
    expect(walks).toBeLessThan(20);
  });

  it('FaultAssertionError — its own name in the runner report', () => {
    expect(new FaultAssertionError('x').name).toBe('FaultAssertionError');
    expect(String(new FaultAssertionError('x'))).toBe('FaultAssertionError: x');
  });
});
