import { runInContainer } from '../testing/run-in-container';

/**
 * The Linux process table (`/proc`, without `ps`) — in a glibc container. Node is
 * PID 1 without init: an orphan passes to it and stays a zombie after SIGKILL
 * (nobody reaps it) — `orphansOf` does not count zombies.
 */
const SCRIPT = `
const { spawnBehindShell, waitForLine, processInfoOf } = require('/pkg/dist/process/index.js');
(async () => {
  const reporter = "console.log('pid', process.pid, process.ppid); setInterval(() => undefined, 1 << 30);";
  const wrapped = spawnBehindShell(process.execPath, ['-e', reporter], { stdio: ['ignore', 'pipe', 'ignore'] });
  const [, pid, ppid] = (await waitForLine(wrapped.shell.stdout, /^pid \\d+ \\d+$/)).split(' ').map(Number);
  await wrapped.descendants();
  wrapped.signal('SIGTERM');
  const exit = await wrapped.exited;
  const orphans = (await wrapped.orphans()).map((info) => info.pid);
  const parentAfter = (await processInfoOf(pid)).ppid;
  process.kill(pid, 'SIGKILL');
  for (;;) {
    const info = await processInfoOf(pid);
    if (info === undefined || info.state.startsWith('Z')) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const afterKill = (await wrapped.orphans()).map((info) => info.pid);
  await wrapped.close();
  console.log(JSON.stringify({ parentWasShell: ppid === wrapped.pid, exit, orphansAreCommand: orphans.length === 1 && orphans[0] === pid, parentAfter, afterKill }));
})().catch((error) => { console.log(JSON.stringify({ crashed: String(error) })); });
`;

describe('orphans on Linux (/proc) in a container', () => {
  it('a command behind a shell survives SIGTERM to the shell and is found; after SIGKILL a zombie is not counted', async () => {
    expect(await runInContainer(SCRIPT)).toEqual({
      parentWasShell: true,
      exit: { code: null, signal: 'SIGTERM' },
      orphansAreCommand: true,
      parentAfter: 1,
      afterKill: [],
    });
  });
});
