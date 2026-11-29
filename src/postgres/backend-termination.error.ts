/**
 * `terminateBackends` did not finish the termination: the server refused on one of
 * the connections (`code` is its code, for example 42501 — no permissions) or the connections did not
 * finish within `waitMs`. `terminated` — whom it managed to terminate before the refusal (they
 * are dead), `failed` — the pids it stopped on.
 */
export class BackendTerminationError extends Error {
  public override readonly name = 'BackendTerminationError';

  public constructor(
    message: string,
    public readonly terminated: readonly number[],
    public readonly failed: readonly number[],
    public readonly code: string | undefined,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
  }
}
