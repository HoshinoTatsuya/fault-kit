/**
 * A promise from the work — exactly one `then` call on the thenable. A lazy thenable
 * (a query builder) runs the work on every `then`: two
 * `Promise.resolve(work)` in different places would run an INSERT twice.
 */
export const asPromise = <T>(work: PromiseLike<T>): Promise<T> =>
  work instanceof Promise ? (work as Promise<T>) : Promise.resolve(work);
