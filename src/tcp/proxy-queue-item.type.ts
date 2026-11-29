/**
 * A direction event in the queue: a chunk of data, the source FIN (`end`) or
 * a source break without FIN (`reset`: RST, a connection failure, destruction of the
 * socket). A close waits in the same queue as the data: under a freeze it
 * does not get through, under a delay it arrives AFTER the data sent before it.
 */
export type ProxyQueueItem =
  | { readonly kind: 'data'; readonly chunk: Buffer; readonly arrivedAt: number }
  | { readonly kind: 'end' | 'reset'; readonly arrivedAt: number };
