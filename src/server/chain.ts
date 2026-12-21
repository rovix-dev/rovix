import { createPublicClient, defineChain, http, type Address, type Hex, type PublicClient } from 'viem';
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

export const pub = (): PublicClient =>
  (client ??= createPublicClient({ chain: chainOf(), transport: http(env().rpcUrl, { batch: { wait: 5, batchSize: 50 }, retryCount: 3, timeout: 15_000 }), pollingInterval: env().network.id === 31337 ? 100 : 1000, cacheTime: 0 }) as PublicClient);

let shared: PublicClient | undefined;
/** The network's public endpoint. Used for log queries when the configured one is too limited. */
export const publicReader = (): PublicClient => (shared ??= createPublicClient({ chain: chainOf(), transport: http(env().network.rpcUrl, { retryCount: 5, retryDelay: 400, timeout: 15_000 }), cacheTime: 0 }) as PublicClient);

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
export const resetChain = () => { client = undefined; shared = undefined; contracts = undefined; };
export const lower = (a: string) => a.toLowerCase() as Address;
export type { Hex };
