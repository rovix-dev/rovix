import { createPublicClient, defineChain, fallback, http, type Address, type Hex, type PublicClient } from 'viem';
import { base, baseSepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { RovixProtocolAbi } from '@contracts/abi';
import { env } from './env';


export interface Contracts { usdc: Address; settlement: Address; reserve: Address; revenue: Address; deployedAt: bigint }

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

/** The other contracts are read from the protocol, so one address is all there is to configure. */
export function getContracts(): Promise<Contracts> {
  return (contracts ??= (async () => {
    const address = protocolAddress();
    const get = (functionName: any) => pub().readContract({ address, abi: RovixProtocolAbi, functionName }) as Promise<any>;
    const [usdc, settlement, reserve, revenue, deployedAt] = await Promise.all([get('usdc'), get('settlement'), get('reserve'), get('revenue'), get('deployedAt')]);
    const expected = env().network.usdc;
    if (expected && usdc.toLowerCase() !== expected.toLowerCase()) throw new Error(`The protocol uses ${usdc}, which is not Circle's USDC on ${env().network.name}`);
    return { usdc, settlement, reserve, revenue, deployedAt };
  })().catch((e) => { contracts = undefined; throw e; }));
}

export const operator = () => { const k = env().operatorKey; if (!k) throw new NotDeployed(); return privateKeyToAccount(k); };
export const receiptSigner = () => { const k = env().receiptKey; if (!k) throw new NotDeployed(); return privateKeyToAccount(k); };
export const resetChain = () => { client = undefined; contracts = undefined; };
export const lower = (a: string) => a.toLowerCase() as Address;
export type { Hex };
