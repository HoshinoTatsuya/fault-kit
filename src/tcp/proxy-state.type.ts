/** The shared proxy state that each direction reads on every transmission. */
export interface ProxyState {
  frozen: boolean;
  latencyMs: number;
}
