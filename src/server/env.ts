import { ROVIX, TIERS } from '@/lib/token';
import { isAddress, isHex, type Address, type Hex } from 'viem';
import { FEATHERLESS } from '@/lib/featherless';
import { EARN, SHARES, TRADE, REGISTRIES, RELEASE, networkFor, type Network } from '@/lib/network';

/** Everything read from the environment, checked once. Secrets never leave this module's callers. */
export interface Env {
  network: Network;
  rpcUrl: string;
  protocol: Address | null;
  databaseUrl: string | null;
  operatorKey: Hex | null;
  receiptKey: Hex | null;
  /** What opens the keys of agents that run by link: one of its own if there is one, else made from the server key. The first is used for new ones. */
  keySecrets: string[];
  cronSecret: string | null;
  confirmations: number;
  logRange: number;
  /** Smallest payment worth its own transaction. Smaller ones go through credits. */
  minPayment: bigint;
  token: { address: Address; tiers: { min: bigint; bps: number }[] } | null;
  /** The ERC-8004 registries, where this network has them. */
  registries: { identity: Address; reputation: Address } | null;
  /** Where desks with real money are opened, once that is open. */
  trade: { address: Address } | null;
  /** Where vaults of stocks are opened and paid from. */
  shares: { address: Address; /** Whether an owner can draw a line under a stock there. */ lines: boolean; /** Earlier ones, which are only emptied. */ older: Address[] } | null;
  /** Where idle USDC can earn, once it is open. */
  earn: { address: Address; vault: Address } | null;
  /** Where AI calls go. Any OpenAI-compatible service whose model list carries prices. */
  models: { url: string; key: string; feeBps: number; auto: string[]; trust: bigint } | null;
}

const key = (name: string): Hex | null => {
  const v = process.env[name]?.trim();
  if (!v) return null;
  const hex = (v.startsWith('0x') ? v : `0x${v}`) as Hex;
  if (!isHex(hex) || hex.length !== 66) throw new Error(`${name} must be a 32-byte hex private key`);
  return hex;
};
const addr = (name: string): Address | null => {
  const v = process.env[name]?.trim();
  if (!v) return null;
  if (!isAddress(v)) throw new Error(`${name} is not a valid address`);
  return v;
};

const current = (chain: number, a: Address | null) => (a && chain === RELEASE.chain && RELEASE.replaced.some((x) => x.toLowerCase() === a.toLowerCase()) ? RELEASE.current : a);

function provider(): Env['models'] {
  const key = process.env.ROVIX_MODELS_KEY?.trim(), url = (process.env.ROVIX_MODELS_URL?.trim() || FEATHERLESS).replace(/\/+$/, '');
  if (!key) return null;
  const feeBps = Number(process.env.ROVIX_MODELS_FEE_BPS ?? 800);
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 3000) throw new Error('ROVIX_MODELS_FEE_BPS must be a whole number up to 3000');
  // How much AI a new account may have used but not yet paid for. It grows with what it has paid.
  return { url, key, feeBps, trust: BigInt(process.env.ROVIX_AI_TRUST ?? 250_000), auto: (process.env.ROVIX_AUTO_MODELS ?? '').split(',').map((m) => m.trim()).filter(Boolean) };
}

let cached: Env | undefined;
export function env(): Env {
  if (cached) return cached;
  const network = networkFor(process.env.NEXT_PUBLIC_ROVIX_CHAIN);
  // On Base these come from src/lib/token.ts, which the site shows. Setting them here replaces that, and "off" stops all discounts.
  const ours = network.id === ROVIX.chain, asked = process.env.ROVIX_FEE_TIERS?.trim() || (ours ? TIERS.map((t) => `${t.tokens}:${t.bps}`).join() : ''), token = addr('ROVIX_TOKEN_ADDRESS') ?? (ours ? ROVIX.address : null);
  // "1000:100,10000:50" means 1,000 tokens for a 1.00% fee, 10,000 for 0.50%.
  const tiers = (asked === 'off' ? '' : asked).split(',').filter(Boolean).map((t) => {
    const m = /^(\d+):(\d+)$/.exec(t.trim());
    if (!m || Number(m[2]) > 150) throw new Error('ROVIX_FEE_TIERS must look like 1000:100,10000:50,100000:0');
    return { min: BigInt(m[1]), bps: Number(m[2]) };
  }).sort((a, b) => (a.min < b.min ? 1 : -1));
  return (cached = {
    network,
    rpcUrl: process.env.ROVIX_RPC_URL?.trim() || network.rpcUrl,
    protocol: current(network.id, addr('NEXT_PUBLIC_ROVIX_PROTOCOL')),
    databaseUrl: process.env.DATABASE_URL?.trim() || process.env.POSTGRES_URL?.trim() || null,
    operatorKey: key('ROVIX_OPERATOR_KEY'),
    receiptKey: key('ROVIX_RECEIPT_KEY') ?? key('ROVIX_OPERATOR_KEY'),
    keySecrets: [process.env.ROVIX_AGENT_KEYS_SECRET?.trim() ?? '', key('ROVIX_OPERATOR_KEY')?.toLowerCase() ?? ''].filter((x) => x.length >= 32),
    cronSecret: process.env.CRON_SECRET?.trim() || null,
    confirmations: Number(process.env.ROVIX_CONFIRMATIONS ?? network.confirmations),
    logRange: Number(process.env.ROVIX_LOG_RANGE ?? 2000),
    minPayment: BigInt(process.env.ROVIX_MIN_PAYMENT ?? 50_000),
    token: token && tiers.length ? { address: token, tiers } : null,
    models: provider(),
    trade: network.id === TRADE.chain ? (TRADE.open ? { address: TRADE.address } : null) : addr('ROVIX_LOCAL_TRADE') ? { address: addr('ROVIX_LOCAL_TRADE')! } : null,
    shares: network.id === SHARES.chain ? (SHARES.open ? { address: SHARES.address, lines: SHARES.version === 2, older: SHARES.older } : null) : addr('ROVIX_LOCAL_SHARES') ? { address: addr('ROVIX_LOCAL_SHARES')!, lines: process.env.ROVIX_LOCAL_SHARES_VERSION === '2', older: addr('ROVIX_LOCAL_SHARES_OLDER') ? [addr('ROVIX_LOCAL_SHARES_OLDER')!] : [] } : null,
    earn: network.id === EARN.chain ? (EARN.open ? { address: EARN.address, vault: EARN.vault } : null) : addr('ROVIX_LOCAL_EARN') ? { address: addr('ROVIX_LOCAL_EARN')!, vault: addr('ROVIX_LOCAL_VAULT')! } : null,
    registries: REGISTRIES[network.id] ?? (addr('ROVIX_LOCAL_IDENTITY') ? { identity: addr('ROVIX_LOCAL_IDENTITY')!, reputation: addr('ROVIX_LOCAL_REPUTATION')! } : null),
  });
}
export const resetEnv = () => { cached = undefined; };

/** What still has to be set before the app can move money. Safe to show anyone. */
export function missingSetup(): { name: string; what: string }[] {
  const e = env(), out: { name: string; what: string }[] = [];
  if (!e.protocol) out.push({ name: 'NEXT_PUBLIC_ROVIX_PROTOCOL', what: 'Address of the deployed Rovix protocol contract' });
  if (!e.databaseUrl && process.env.NODE_ENV === 'production' && !process.env.ROVIX_EMBEDDED_DB) out.push({ name: 'DATABASE_URL', what: 'Postgres database for the ledger' });
  if (!e.operatorKey) out.push({ name: 'ROVIX_OPERATOR_KEY', what: 'Key that submits signed payments and pays their gas' });
  return out;
}
