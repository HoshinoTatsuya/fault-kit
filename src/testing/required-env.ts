/** A run environment variable; if absent — a refusal, not a skip: a silently unchecked spec is worse than a failed one. */
export const requiredEnv = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(
      `${name} is not set: run via pnpm test (scripts/with-postgres.sh, scripts/with-redis.sh)`,
    );
  }
  return value;
};
