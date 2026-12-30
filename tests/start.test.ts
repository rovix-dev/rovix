import { describe, expect, it } from 'vitest';
import { STEPS, amountsFor } from '@/lib/start';

describe('the limits a new agent starts with', () => {
  it('stay close to the money it is given, with a top', () => {
    const at = (usd: number) => { const a = amountsFor(BigInt(usd * 1e6)); return [a.per, a.day, a.month, a.ai].map(Number); };
    expect(at(1)).toEqual([0.5, 1, 10, 1]); expect(at(1.67)).toEqual([1, 2, 20, 2]); expect(at(5)).toEqual([3, 5, 50, 5]); expect(at(20)).toEqual([10, 20, 200, 20]); expect(at(50)).toEqual([25, 50, 500, 20]); expect(at(100)).toEqual([50, 100, 1000, 20]); expect(at(500)).toEqual([100, 500, 5000, 20]); expect(at(1_000_000)).toEqual([100, 500, 5000, 20]);
    expect(amountsFor(null)).toEqual(amountsFor(0n)); expect(amountsFor(0n)).toEqual(amountsFor(1_000_000n));
  });
  it('are always limits the contract accepts, and steps the sliders can show', () => {
    for (let usd = 0; usd < 1200; usd += 0.5) { const a = amountsFor(BigInt(Math.round(usd * 1e6))), [per, day, month, ai] = [a.per, a.day, a.month, a.ai].map(Number); expect(per <= day && day <= month && ai <= day).toBe(true); for (const n of [per, day, month, ai]) expect(STEPS).toContain(n); }
  });
});
