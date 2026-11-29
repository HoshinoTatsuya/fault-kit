/**
 * A window witness: `count` consecutive calls over a CORRECT path (the
 * same server directly, a neighbouring server). The window "the server managed to answer twenty
 * times, and the client behind the failure — not once" does not depend on the machine's speed the way
 * a clock threshold does: a slow machine slows down both sides.
 */
export const roundTrips = async (count: number, once: () => PromiseLike<unknown>): Promise<void> => {
  if (!Number.isSafeInteger(count) || count < 1) {
    throw new RangeError(`the number of witness calls must be an integer no less than 1, got ${count}`);
  }
  for (let index = 0; index < count; index += 1) {
    await once();
  }
};
