/**
 * The full suite is run ONLY via `pnpm test` (jest-groups: groups of
 * ≤300 tests, ≤2 workers, sequentially). Plain `jest` is for one or two
 * files, and also with --maxWorkers=2.
 *
 * The package's primitives produce hangs ON PURPOSE (a frozen proxy, a silent
 * DNS, a Redis pause, transaction holders). That is why every spec has a ceiling
 * (`testTimeout`, long ones — their own), and `forceExit` does not let a forgotten handle
 * hold the process after the run. Handle leaks are not hidden by this: they are
 * caught by the resource specs (comparing `process.getActiveResourcesInfo()` before and
 * after `close()`), not by waiting for jest to exit.
 *
 * The `src/process/` specs send signals to processes and run ONLY in a throwaway
 * Linux container (`pnpm run test:process`, the config jest.process.config.js):
 * the directory is excluded here, and plain jest on the host will not run them.
 */
/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/*.spec.ts'],
  testPathIgnorePatterns: ['/node_modules/', '\\.docker\\.spec\\.ts$', '<rootDir>/src/process/'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
  maxWorkers: 2,
  testTimeout: 15000,
  forceExit: true,
  clearMocks: true,
  restoreMocks: true,
};
