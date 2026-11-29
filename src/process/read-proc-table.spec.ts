import { readdir, readFile } from 'node:fs/promises';

import { PROC_READ_CONCURRENCY } from './proc-read-concurrency.constant';
import { readProcTable } from './read-proc-table';

jest.mock('node:fs/promises');

/** The `/proc` table on a fake file system: read errors and concurrency are visible precisely. */
const errno = (code: string): NodeJS.ErrnoException => Object.assign(new Error(code), { code });

describe('readProcTable (a fake /proc)', () => {
  const dir = jest.mocked(readdir);
  const file = jest.mocked(readFile);
  let open = 0;
  let peak = 0;

  const fakeProc = (
    pids: number[],
    fail: (path: string) => NodeJS.ErrnoException | undefined = () => undefined,
  ) => {
    dir.mockResolvedValue(['self', ...pids.map(String), 'meminfo'] as never);
    file.mockImplementation((async (path: string) => {
      open += 1;
      peak = Math.max(peak, open);
      await new Promise((resolve) => setImmediate(resolve));
      open -= 1;
      const error = fail(path);
      if (error !== undefined) {
        throw error;
      }
      const pid = Number(path.split('/')[2]);
      return path.endsWith('/stat')
        ? `${pid} (node (x)) S 1 ${pid} ${pid} 0 -1 0 0 0 0 0 0 0 0 20 0 1 0 0 ${1000 + pid} 0 0`
        : `node\0-e\0x\0`;
    }) as never);
  };

  beforeEach(() => {
    open = 0;
    peak = 0;
  });

  it('parsing: the fields after the last ")", the command from cmdline; in ascending pid order', async () => {
    fakeProc([12, 3]);
    expect(await readProcTable()).toEqual([
      { pid: 3, ppid: 1, pgid: 3, state: 'S', startedAt: '1003', command: 'node -e x' },
      { pid: 12, ppid: 1, pgid: 12, state: 'S', startedAt: '1012', command: 'node -e x' },
    ]);
  });

  it(`no more than ${PROC_READ_CONCURRENCY} files are open at once, however many processes there are`, async () => {
    fakeProc(Array.from({ length: 500 }, (_, index) => index + 2));
    expect(await readProcTable()).toHaveLength(500);
    expect(PROC_READ_CONCURRENCY).toBe(16);
    expect(peak).toBeLessThanOrEqual(16);
    expect(peak).toBeGreaterThan(1);
  });

  it('a process exited (ENOENT, ESRCH) or is not visible (EACCES, EPERM) — skipped; cmdline unavailable — the name from stat', async () => {
    fakeProc([2, 3, 4, 5, 6], (path) =>
      path === '/proc/2/stat'
        ? errno('ENOENT')
        : path === '/proc/3/stat'
          ? errno('ESRCH')
          : path === '/proc/4/stat'
            ? errno('EACCES')
            : path === '/proc/5/stat'
              ? errno('EPERM')
              : path === '/proc/6/cmdline'
                ? errno('ENOENT')
                : undefined,
    );
    expect((await readProcTable()).map((row) => [row.pid, row.command])).toEqual([[6, 'node (x)']]);
  });

  it('other read errors (EMFILE) are a refusal, not a silently lost process', async () => {
    fakeProc([2, 3], (path) => (path === '/proc/3/stat' ? errno('EMFILE') : undefined));
    await expect(readProcTable()).rejects.toMatchObject({ code: 'EMFILE' });
  });
});
