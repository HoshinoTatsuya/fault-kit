/**
 * The result of `turnsDuring`. `turns` — in how many event loop turns
 * the work's code ran; `longestTurnShare` — the share of the longest of them in
 * the CPU time of the whole work (0..1; work without time — 0).
 */
export interface TurnsDuringReport<T> {
  readonly value: T;
  readonly turns: number;
  readonly longestTurnShare: number;
}
