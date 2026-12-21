/** All amounts are USDC base units (6 decimals) held as bigint. */
export const USDC_DECIMALS = 6;
const ONE = 1_000_000n;

/** Parse what a person typed. Returns null rather than guessing. */
export function parseUsd(input: string): bigint | null {
  const s = input.trim().replace(/^\$/, '').replace(/,(?=\d{3}(\D|$))/g, '');
  const m = /^(\d{1,12})?(?:\.(\d{0,6}))?$/.exec(s);
  if (!m || (!m[1] && !m[2])) return null;
  return BigInt(m[1] ?? '0') * ONE + BigInt((m[2] ?? '').padEnd(6, '0'));
}

/** Whole cents, rounded down so it never shows more than there is. */
export const formatCents = (v: bigint | string) => { const n = BigInt(v); return formatUsd((n / 10_000n) * 10_000n); };

/** Two decimals normally, more only when the amount needs them. */
export function formatUsd(v: bigint | string | number, opts: { sign?: boolean; symbol?: boolean } = {}): string {
  const n = BigInt(v), neg = n < 0n, a = neg ? -n : n;
  const frac = (a % ONE).toString().padStart(6, '0').replace(/0+$/, '').padEnd(2, '0');
  const whole = (a / ONE).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : opts.sign ? '+' : ''}${opts.symbol === false ? '' : '$'}${whole}.${frac}`;
}

export const feeFor = (amount: bigint, bps: number) => (amount * BigInt(bps)) / 10_000n;
