/**
 * At least one field of `T` is required: an empty object `{}` is a type error, not
 * only a refusal at runtime. For filters where "empty" does not mean "all".
 */
export type AtLeastOne<T> = { [K in keyof T]-?: Required<Pick<T, K>> & Partial<Omit<T, K>> }[keyof T];
