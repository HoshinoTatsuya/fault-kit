import { nextTurn } from './next-turn';

/**
 * Windows of turns and spec helper functions are built on `nextTurn`.
 * If it stops yielding to the loop (`() => undefined`, a microtask), the turn
 * specs stay green while checking nothing: this spec is their foundation.
 */
describe('nextTurn', () => {
  it('it lets through a macrotask set before the call — it is a loop turn, not a microtask', async () => {
    let ran = false;
    setImmediate(() => {
      ran = true;
    });
    await nextTurn();
    expect(ran).toBe(true);
  });

  it('microtasks set after the call run before it resolves', async () => {
    const order: string[] = [];
    const turn = nextTurn().then(() => order.push('turn'));
    void Promise.resolve().then(() => order.push('microtask'));
    await turn;
    expect(order).toEqual(['microtask', 'turn']);
  });
});
