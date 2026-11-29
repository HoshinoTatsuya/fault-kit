/** The process primitive does not support this platform (Windows: no POSIX process groups and no `/bin/sh`). */
export class UnsupportedPlatformError extends Error {
  public override readonly name = 'UnsupportedPlatformError';

  public constructor(public readonly platform: string) {
    super(`the process primitives do not support the platform ${platform}: Linux or macOS is required`);
  }
}
