import { runInContainer } from '../testing/run-in-container';

/**
 * A spec failed without calling close(), and the spec process exited normally: what the package
 * started is finished off by the exit handler. In the container there is a process that
 * starts things and exits, and the checker looks at the table after it exits.
 */
const SCRIPT = `
const { spawnSync } = require('node:child_process');
const { processInfoOf } = require('/pkg/dist/process/index.js');
const child = \`
  const { SigtermIgnorer, spawnBehindShell, waitForLine } = require('/pkg/dist/process/index.js');
  (async () => {
    const ignorer = SigtermIgnorer.start();
    await ignorer.ready;
    const wrapped = spawnBehindShell(process.execPath, ['-e', "console.log('pid', process.pid); setInterval(() => {}, 1e9)"], { stdio: ['ignore', 'pipe', 'ignore'] });
    const line = await waitForLine(wrapped.shell.stdout, /^pid [0-9]+$/);
    console.log(JSON.stringify({ ignorer: ignorer.pid, command: Number(line.split(' ')[1]) }));
    process.exit(0);
  })();
\`;
(async () => {
  const run = spawnSync(process.execPath, ['-e', child], { encoding: 'utf8', timeout: 20000 });
  const pids = JSON.parse(run.stdout.trim().split('\\n').pop());
  const alive = async (pid) => { const info = await processInfoOf(pid); return info !== undefined && !info.state.startsWith('Z'); };
  const result = {};
  for (const [name, pid] of Object.entries(pids)) {
    for (let i = 0; i < 100 && (await alive(pid)); i += 1) await new Promise((r) => setTimeout(r, 20));
    result[name] = await alive(pid);
  }
  console.log(JSON.stringify(result));
})().catch((error) => console.log(JSON.stringify({ crashed: String(error) })));
`;

describe('ExitGuard on a real process exit (container)', () => {
  it('SigtermIgnorer and a command behind a shell without close() are dead after the starter exits', async () => {
    expect(await runInContainer(SCRIPT)).toEqual({ ignorer: false, command: false });
  });
});
