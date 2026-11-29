import type { AtLeastOne } from '../at-least-one.type';
import type { RedisClientConditions } from './redis-client-conditions.type';

/**
 * Which clients to break (see `RedisClientConditions`). At least one condition
 * is required — both by the type and by a refusal at runtime: an empty filter does not mean "all".
 */
export type RedisClientFilter = AtLeastOne<RedisClientConditions>;
