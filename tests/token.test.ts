import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { getAddress } from 'viem';
import { ROVIX, STANDARD, TIERS, aiFee } from '@/lib/token';
import { env, resetEnv } from '@/server/env';

it('shows one address for $ROVIX everywhere, with a checksum that catches a wrong letter', () => {
  expect(getAddress(ROVIX.address)).toBe(ROVIX.address); expect(ROVIX.short).toBe(`${ROVIX.address.slice(0, 6)}\u2026${ROVIX.address.slice(-4)}`);
  const readme = readFileSync('README.md', 'utf8').split('## Token')[1].split('\n## ')[0], said = readme.match(/0x[0-9a-fA-F]{40}/g)!; expect(said.length).toBe(2); for (const a of said) expect(a).toBe(ROVIX.address);
});

it('charges what the token page says, and can be switched off', () => {
  const was = { ...process.env }, set = (o: Record<string, string>) => { process.env = { ...was, ...o } as any; resetEnv(); };
  try {
    set({ NEXT_PUBLIC_ROVIX_CHAIN: '8453' }); expect(env().token!.address).toBe(ROVIX.address); expect(env().token!.tiers).toEqual([...TIERS].reverse().map((t) => ({ min: BigInt(t.tokens), bps: t.bps })));
    set({ NEXT_PUBLIC_ROVIX_CHAIN: '8453', ROVIX_FEE_TIERS: 'off' }); expect(env().token).toBeNull(); set({ NEXT_PUBLIC_ROVIX_CHAIN: '84532' }); expect(env().token).toBeNull();
  } finally { process.env = was; resetEnv(); }
  expect(TIERS.map((t) => aiFee(STANDARD.aiBps, t.bps))).toEqual([533, 267, 133]); expect(aiFee(800, 150)).toBe(800); expect(aiFee(800, 0, 0)).toBe(800);
  for (let i = 1; i < TIERS.length; i++) { expect(TIERS[i].tokens).toBeGreaterThan(TIERS[i - 1].tokens); expect(TIERS[i].bps).toBeLessThan(TIERS[i - 1].bps); }
});
