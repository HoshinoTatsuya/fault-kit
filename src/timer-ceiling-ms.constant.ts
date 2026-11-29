/**
 * The largest Node timer delay: 2³¹−1 ms (≈24.8 days). Above it
 * `setTimeout` silently sets 1 ms, and "very long" turns into "right away".
 */
export const TIMER_CEILING_MS = 2_147_483_647;
