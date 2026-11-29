/** The difference of two sets regardless of order: what is missing and what is unexpected (with multiplicity). */
export interface MembersDiff<T> {
  readonly missing: readonly T[];
  readonly unexpected: readonly T[];
}
