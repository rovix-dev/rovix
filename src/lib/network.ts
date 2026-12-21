import type { Address } from 'viem';
import { base, baseSepolia } from 'viem/chains';

export interface Network {
  id: number; name: string; usdc: Address | null; explorer: string | null; rpcUrl: string; confirmations: number; testnet: boolean;
  /** USDC's EIP-712 name differs between Base and Base Sepolia. */
  usdcName: string;
}

/** USDC addresses are Circle's published deployments. */
export const NETWORKS: Record<number, Network> = {
  8453: { id: 8453, name: 'Base', usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', explorer: 'https://basescan.org', rpcUrl: base.rpcUrls.default.http[0], confirmations: 3, testnet: false, usdcName: 'USD Coin' },
  84532: { id: 84532, name: 'Base Sepolia', usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', explorer: 'https://sepolia.basescan.org', rpcUrl: baseSepolia.rpcUrls.default.http[0], confirmations: 2, testnet: true, usdcName: 'USDC' },
  31337: { id: 31337, name: 'Local chain', usdc: (process.env.NEXT_PUBLIC_ROVIX_LOCAL_USDC as Address | undefined) ?? null, explorer: null, rpcUrl: 'http://127.0.0.1:8545', confirmations: 0, testnet: true, usdcName: 'USDC' },
};

export function networkFor(id: string | undefined): Network {
  const n = NETWORKS[Number(id || 84532)];
  if (!n) throw new Error(`Unsupported chain ${id}. Use 8453 (Base), 84532 (Base Sepolia) or 31337 (local).`);
  return n;
}

/**
 * Tokenized stocks issued by Coinbase on Base mainnet. Always matched by address:
 * copies with the same ticker exist. They are not deployed on Base Sepolia.
 */
export const STOCKS = [
  { symbol: 'NVDAc', name: 'NVIDIA', address: '0xb20000000000000000000078ee7ce2fE4908108C' as Address },
  { symbol: 'ANTc', name: 'Anthropic', address: '0xb20000000000000000000016e38FD364d271Ba28' as Address },
];
