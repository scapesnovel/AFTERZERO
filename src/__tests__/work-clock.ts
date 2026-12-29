/** The second between two calls to one place passes at once in tests with a clock of their own, and moves that clock. Used by a mock of `node:timers/promises`. */
export const clock: { pass: (ms: number) => void } = { pass: () => {} };
