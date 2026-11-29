import type { HorizonHolder } from './horizon-holder.type';

/** The horizon age (0 — nobody holds it) and the holders, the oldest first. */
export interface HorizonReport {
  readonly age: number;
  readonly holders: readonly HorizonHolder[];
}
