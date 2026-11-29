import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { realProcess } from '../real-process';
import { runInContainer } from '../testing/run-in-container';

/**
 * The spec helper `runInContainer` against a FAKE `docker` in PATH. The spec
 * lies here, not next to the helper: it starts processes, and such
 * specs run only in a throwaway Linux container (`pnpm run test:process`).
 */
describe('runInContainer: docker refusals', () => {
  let bin: string;
  let path: string | undefined;

  beforeEach(() => {
    bin = mkdtempSync(join(tmpdir(), 'fake-docker-'));
    // The PATH of the real process: spawn reads it, not the copy of the environment jest gives the spec.
    path = realProcess.env.PATH;
    realProcess.env.PATH = `${bin}:${path ?? ''}`;
  });

  afterEach(() => {
    realProcess.env.PATH = path;
    rmSync(bin, { recursive: true, force: true });
  });

  const fakeDocker = (body: string): void => {
    const file = join(bin, 'docker');
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
  };

  /** docker exited right away (a wrong argument, no daemon) while tar is still writing dist: a write into a closed pipe is EPIPE. */
  it('docker exited without reading stdin — a refusal with the codes, not a tar hanging until the timer', async () => {
    fakeDocker('exit 125');
    await expect(runInContainer('console.log(1)')).rejects.toThrow(
      /the container did not finish its work: .*docker 125/,
    );
  });

  it('the container printed nothing — a refusal with a reason, not a parse SyntaxError', async () => {
    fakeDocker('cat >/dev/null; exit 0');
    await expect(runInContainer('void 0')).rejects.toThrow('the container printed nothing');
  });
});
