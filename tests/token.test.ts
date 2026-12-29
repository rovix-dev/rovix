import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { getAddress } from 'viem';
import { ROVIX } from '@/content/site';

it('shows one address for $ROVIX everywhere, with a checksum that catches a wrong letter', () => {
  expect(getAddress(ROVIX.address)).toBe(ROVIX.address); expect(ROVIX.short).toBe(`${ROVIX.address.slice(0, 6)}\u2026${ROVIX.address.slice(-4)}`);
  const readme = readFileSync('README.md', 'utf8').split('## Token')[1].split('\n## ')[0], said = readme.match(/0x[0-9a-fA-F]{40}/g)!; expect(said.length).toBe(2); for (const a of said) expect(a).toBe(ROVIX.address);
});
