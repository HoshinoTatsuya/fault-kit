/**
 * Specs in a container (`*.docker.spec.ts`): getaddrinfo with the container's DNS,
 * the Linux process table. They need docker and a built `dist` — run with
 * `pnpm run test:docker` (a build, then jest-groups). The test ceiling has
 * headroom for the container start.
 */
const base = require('./jest.config.js');

/** @type {import('jest').Config} */
module.exports = {
  ...base,
  testMatch: ['**/*.docker.spec.ts'],
  testPathIgnorePatterns: ['/node_modules/'],
  testTimeout: 120000,
};
