/**
 * Process specs (`src/process/*.spec.ts`): code that sends signals runs
 * only in a throwaway Linux container (`scripts/in-linux-container.sh`,
 * run with `pnpm run test:process`). On the host neither
 * `pnpm test` nor plain jest runs them: the main config excludes the directory.
 */
const base = require('./jest.config.js');

/** @type {import('jest').Config} */
module.exports = {
  ...base,
  roots: ['<rootDir>/src/process'],
  testPathIgnorePatterns: ['/node_modules/', '\\.docker\\.spec\\.ts$'],
  testTimeout: 30000,
};
