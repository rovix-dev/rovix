import { createPublicClient, defineChain, fallback, http, type Address, type Hex, type PublicClient } from 'viem';
import { base, baseSepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { RovixProtocolAbi } from '@contracts/abi';
import { EARN, RELEASE, SHARES, TRADE } from '@/lib/network';
import { env } from './env';


export interface Contracts { usdc: Address; settlement: Address; reserve: Address; revenue: Address; stocks: Address; deployedAt: bigint }

let client: PublicClient | undefined, contracts: Promise<Contracts> | undefined;

export const chainOf = () => {
  const { network, rpcUrl } = env();
  return network.id === 8453 ? base : network.id === 84532 ? baseSepolia
    : defineChain({ id: network.id, name: network.name, nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });
};

/** Reads and sends go to our own endpoint. The free ones only step in when it does not answer. */
export const pub = (): PublicClient => {
  if (client) return client;
  const { network, rpcUrl } = env(), via = (url: string, retryCount: number) => http(url, { batch: { wait: 5, batchSize: 50 }, retryCount, timeout: 15_000 });
  const others = [...new Set([network.rpcUrl, ...network.logUrls.map(([u]) => u)])].filter((u) => u !== rpcUrl);
  return (client = createPublicClient({ chain: chainOf(), transport: network.logUrls.length ? fallback([via(rpcUrl, 2), ...others.map((u) => via(u, 0))], { retryCount: 1 }) : via(rpcUrl, 3), pollingInterval: network.id === 31337 ? 100 : 1000, cacheTime: 0 }) as PublicClient);
};

/** Whether the endpoint we were given answers, and for the right network. The spares would otherwise hide a bad one. Never says what it is. */
export async function ownConnection(): Promise<'not set' | 'working' | 'not answering' | 'wrong network'> {
  const { network, rpcUrl } = env();
  if (rpcUrl === network.rpcUrl) return 'not set';
  try {
    const r = await fetch(rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }), signal: AbortSignal.timeout(6_000), cache: 'no-store' }), id = Number((await r.json())?.result);
    return !id ? 'not answering' : id === network.id ? 'working' : 'wrong network';
  } catch { return 'not answering'; }
}

export function protocolAddress(): Address {
  const p = env().protocol;
  if (!p) throw new NotDeployed();
  return p;
}
export class NotDeployed extends Error { constructor() { super('The Rovix contracts are not configured'); } }

/** Puts the current contracts on chain if they are not there yet. They can only land at this one address, once. */
async function deployRelease(address: Address) {
  const { release } = await import('./release');
  await land(address, () => release(env().network.usdc!, RELEASE.admin, operator().address), 13_000_000n);
}
let earnReady = false;
/** The same for RovixEarn, which came later and stands on its own. */
export async function deployEarn() {
  const e = env().earn; if (!e || earnReady) return;
  const { earnRelease } = await import('./release');
  if (env().network.id === EARN.chain) await land(e.address, () => earnRelease(protocolAddress(), e.vault), 2_500_000n);
  earnReady = true;
}
let tradeReady = false;
export async function deployTrade() {
  const t = env().trade; if (!t || tradeReady) return;
  const { tradeRelease } = await import('./release');
  if (env().network.id === TRADE.chain) await land(t.address, () => tradeRelease(protocolAddress()), 9_000_000n);
  tradeReady = true;
}
let sharesReady = false;
export async function deployShares() {
  const s = env().shares; if (!s || sharesReady) return;
  const { sharesRelease } = await import('./release');
  if (env().network.id === SHARES.chain) await land(s.address, () => sharesRelease(protocolAddress()), 14_000_000n);
  sharesReady = true;
}
async function land(address: Address, make: () => { address: Address; data: Hex }, gas: bigint) {
  const live = async () => ((await pub().getCode({ address })) ?? '0x').length > 2;
  if (await live()) return;
  const { FACTORY } = await import('./release'), { withLease } = await import('./db'), me = operator(), r = make();
  if (r.address !== address) throw new Error(`These contracts would land at ${r.address}, not ${address}. Update the address before shipping a change to them.`);
  await withLease('release', 90, async () => {
    if (await live()) return;
    const [nonce, fees] = await Promise.all([pub().getTransactionCount({ address: me.address, blockTag: 'pending' }), pub().estimateFeesPerGas()]);
    const raw = await me.signTransaction({ chainId: chainOf().id, type: 'eip1559', to: FACTORY, data: r.data, gas, nonce, maxFeePerGas: fees.maxFeePerGas * 2n, maxPriorityFeePerGas: fees.maxPriorityFeePerGas });
    const hash = await pub().sendRawTransaction({ serializedTransaction: raw });
    console.log('deploying the contracts in', hash);
    await pub().waitForTransactionReceipt({ hash, timeout: 40_000 });
  });
  for (let i = 0; i < 15 && !(await live()); i++) await new Promise((ok) => setTimeout(ok, 1000));
  if (!(await live())) throw new Error('The contracts are still being deployed.');
}

/** The other contracts are read from the protocol, so one address is all there is to configure. */
export function getContracts(): Promise<Contracts> {
  return (contracts ??= (async () => {
    const address = protocolAddress();
    const get = (functionName: any) => pub().readContract({ address, abi: RovixProtocolAbi, functionName }) as Promise<any>;
    const all = () => Promise.all([get('usdc'), get('settlement'), get('reserve'), get('revenue'), get('stocks'), get('deployedAt')]);
    const [usdc, settlement, reserve, revenue, stocks, deployedAt] = await all().catch(async (e) => { if (address !== RELEASE.current) throw e; await deployRelease(address); return all(); });
    const expected = env().network.usdc;
    if (expected && usdc.toLowerCase() !== expected.toLowerCase()) throw new Error(`The protocol uses ${usdc}, which is not Circle's USDC on ${env().network.name}`);
    return { usdc, settlement, reserve, revenue, stocks, deployedAt };
  })().catch((e) => { contracts = undefined; throw e; }));
}

export const operator = () => { const k = env().operatorKey; if (!k) throw new NotDeployed(); return privateKeyToAccount(k); };
export const receiptSigner = () => { const k = env().receiptKey; if (!k) throw new NotDeployed(); return privateKeyToAccount(k); };
export const resetChain = () => { client = undefined; contracts = undefined; earnReady = false; tradeReady = false; sharesReady = false; };
export const lower = (a: string) => a.toLowerCase() as Address;
export type { Hex };
