// Sliders move in even steps by feel, from ten cents to a hundred thousand dollars. Any amount can be typed.
export const STEPS = [0.1, 0.25, 0.5, 1, 2, 3, 5, 7.5, 10, 15, 20, 25, 30, 40, 50, 75, 100, 150, 200, 250, 300, 400, 500, 750, 1000, 1500, 2000, 3000, 5000, 7500, 10000, 15000, 25000, 50000, 100000];

/**
 * Where a new agent starts, from the money it is given. That money is the real ceiling, so these only
 * stop one mistake from taking all of it: half in one payment, all of it in a day, and ten times it in
 * 30 days. They stay close to the money for a small agent too, and there is a top so a large one starts careful.
 */
const step = (n: number, least: number, most: number) => String(Math.min(most, Math.max(least, STEPS.find((s) => s >= n) ?? most)));
export const amountsFor = (money: bigint | null) => { const n = Number(money ?? 0n) / 1e6; return { per: step(n / 2, 0.5, 100), day: step(n, 1, 500), month: step(n * 10, 10, 5000), ai: step(n, 1, 20) }; };
