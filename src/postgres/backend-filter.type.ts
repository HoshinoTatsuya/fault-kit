import type { AtLeastOne } from '../at-least-one.type';
import type { BackendConditions } from './backend-conditions.type';

/**
 * Which connections to terminate. At least one condition is required — both by the type and
 * by a refusal at runtime: an empty filter does not mean "all".
 *
 * The scope is the CURRENT database of the connection the call goes through: holders
 * of a neighbouring database (a database per spec file, jest workers in parallel) are not
 * terminated. Another database — `database: '<name>'`; the whole cluster — explicitly,
 * `anyDatabase: true` (together with `database` — a type error and a refusal).
 */
export type BackendFilter =
  | (AtLeastOne<BackendConditions> & { readonly anyDatabase?: never })
  | (AtLeastOne<Omit<BackendConditions, 'database'>> & {
      readonly anyDatabase: true;
      readonly database?: never;
    });
