/**
 * The real Node process object — bypassing the global `process`. jest gives
 * the spec a COPY of the process (`jest-util createProcessObject`, without `_events`) and the same
 * copy for `require('node:process')`: a subscription to its 'exit' or a signal never
 * fires — the copy does not exit. Before jest 30.5 the real process was
 * returned by `process.getBuiltinModule('node:process')`; jest 30.5 replaced the copy's
 * `getBuiltinModule` with its own registry, and that one returns the same copy. That is why
 * `process` is taken from Node's main realm: the function constructor of a
 * built-in Node function that the jest environment passes as is (`Buffer`).
 * Outside jest it is the same realm and the same `process`.
 *
 * Fake timers (`jest.useFakeTimers()`) substitute the copy's `nextTick`, not
 * the real process's — that is why the package's `nextTick` is taken from here as well.
 */
export const realProcess: NodeJS.Process =
  (new (Buffer.constructor as FunctionConstructor)(
    'return typeof process === "object" ? process : undefined',
  )() as NodeJS.Process | undefined) ?? globalThis.process;
