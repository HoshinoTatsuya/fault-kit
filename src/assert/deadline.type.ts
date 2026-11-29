/**
 * A window boundary without wall clocks: an explicit event (a promise that resolves
 * when the boundary has come) or a number of event loop turns (`setImmediate`
 * macrotasks). Turns are suitable only for work WITHOUT I/O: how many
 * turns a network answer takes depends on the machine's speed. For the network the boundary is
 * a witness event: "in this time the server answered directly twenty times".
 */
export type Deadline = PromiseLike<unknown> | { readonly turns: number };
