/**
 * Package entry points and optional peer dependencies. `pg` and `ioredis` are
 * optional: a project that needs only the proxy or the assertions does not need
 * to install them. That is why neither the root nor /tcp, /dns, /process, /redis
 * load either of them, while /postgres loads `pg` (the control of the substitution:
 * without it the green checks below could mean "the substitution did not work").
 */
describe('package entry points', () => {
  const forbid = (): void => {
    jest.doMock('pg', () => {
      throw new Error('pg loaded');
    });
    jest.doMock('ioredis', () => {
      throw new Error('ioredis loaded');
    });
  };

  it.each(['./index', './tcp/index', './dns/index', './process/index', './redis/index'])(
    '%s loads without pg and ioredis',
    (entry) => {
      jest.isolateModules(() => {
        forbid();
        const api = require(entry) as Record<string, unknown>;
        expect(Object.keys(api).length).toBeGreaterThan(0);
      });
    },
  );

  it('the /postgres entry point loads pg', () => {
    jest.isolateModules(() => {
      forbid();
      expect(() => require('./postgres/index')).toThrow('pg loaded');
    });
  });
});
