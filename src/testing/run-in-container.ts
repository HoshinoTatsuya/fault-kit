import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

import { collectText } from './collect-text';

/**
 * Run a Node program in a throwaway node:24-bookworm-slim container
 * (glibc, Linux) with the package's built `dist` in /pkg/dist and return the last
 * line of output parsed as JSON.
 *
 * `dist` arrives in the container as an archive through stdin, not as a volume: with
 * docker-in-docker (CI) the volume path would be looked up on the daemon's machine, where it does not exist.
 * `--rm`: the container is removed on any outcome; the ceiling is the test timeout and
 * our own timer (on it the docker process is removed).
 */
export const runInContainer = async (
  script: string,
  dockerArgs: readonly string[] = [],
): Promise<unknown> => {
  const dist = resolve(__dirname, '..', '..', 'dist');
  // A name — so that the container itself can be removed on timeout: a killed docker client does not stop it.
  const name = `fault-kit-spec-${randomBytes(6).toString('hex')}`;
  const tar = spawn('tar', ['-C', dist, '-cf', '-', '.'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const docker = spawn(
    'docker',
    [
      'run',
      '--rm',
      '-i',
      '--name',
      name,
      ...dockerArgs,
      process.env.FAULT_KIT_DOCKER_IMAGE ?? 'node:24-bookworm-slim',
      'sh',
      '-c',
      'mkdir -p /pkg/dist && tar -xf - -C /pkg/dist && exec node -e "$0"',
      script,
    ],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  );
  tar.stdout.pipe(docker.stdin);
  // docker exited without reading the archive to the end (a wrong argument, no daemon or image):
  // Node closes its stdin, the pipe is detached, and tar, which has nowhere to write,
  // would hang until the timer (a probe in a container: tar does not exit); a write into an already
  // closed pipe is EPIPE on stdin without a handler. The tar read is closed —
  // tar gets SIGPIPE and exits; the refusal below shows the codes.
  const stopTar = (): void => {
    tar.stdout.destroy();
  };
  docker.stdin.on('error', stopTar);
  docker.stdin.on('close', stopTar);
  const failedToStart = new Promise<never>((_, reject) => {
    for (const [tool, child] of [
      ['tar', tar],
      ['docker', docker],
    ] as const) {
      child.once('error', (error) =>
        reject(new Error(`${tool} did not start (${tool} is required in PATH): ${error.message}`)),
      );
    }
  });
  failedToStart.catch(() => undefined);
  const stdoutText = collectText(docker.stdout);
  const timer = setTimeout(() => {
    spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
    docker.kill('SIGKILL');
  }, 100_000);
  try {
    const [tarCode, dockerCode] = await Promise.race([
      failedToStart,
      Promise.all(
        [tar, docker].map(
          (child) => new Promise<number | null>((done) => child.once('close', (code) => done(code))),
        ),
      ),
    ]);
    if (tarCode !== 0 || dockerCode !== 0) {
      throw new Error(
        `the container did not finish its work: tar ${tarCode}, docker ${dockerCode}; output: ${stdoutText().slice(-500)}`,
      );
    }
  } finally {
    clearTimeout(timer);
  }
  const output = stdoutText().trim();
  if (output === '') {
    throw new Error('the container printed nothing: the last output line was expected to be JSON');
  }
  const lines = output.split('\n');
  return JSON.parse(lines[lines.length - 1] as string);
};
