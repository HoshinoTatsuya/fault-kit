import { realProcess } from '../real-process';

/** The CPU time of THIS thread, µs: the time when the thread is off the core is not included. */
export const threadCpuMicros = (): number => {
  const usage = realProcess.threadCpuUsage();
  return usage.user + usage.system;
};
