/**
 * A refusal of a package assertion: the work did not settle before the deadline, settled in
 * a window where it should not have, or the sets did not match. Its own name — so that
 * the runner report shows that a fault assertion failed, not the code.
 */
export class FaultAssertionError extends Error {
  public override readonly name = 'FaultAssertionError';
}
