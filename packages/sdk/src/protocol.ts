import { encodePacked, hashTypedData, keccak256, stringToHex, type Address, type Hex } from 'viem';

/** Six characters an agent and its owner's screen both show, so the owner can see they are approving the right one. */
export const linkCode = (address: string) => `${address.slice(2, 5)}-${address.slice(-3)}`.toUpperCase();

/** What agents, the API and the contracts all sign and hash. One definition for all three. */

export const paymentTypes = {
  Payment: [
    { name: 'agentId', type: 'uint256' }, { name: 'payee', type: 'address' }, { name: 'amount', type: 'uint256' },
    { name: 'maxFee', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }, { name: 'ref', type: 'bytes32' },
  ],
} as const;

/** Paying from a stock signs which stock and the most of it that may be sold. */
export const stockPaymentTypes = { StockPayment: [...paymentTypes.Payment, { name: 'stock', type: 'address' }, { name: 'maxIn', type: 'uint256' }] } as const;

/** Paying from a vault of stocks. `amount` is in dollars. `inStock` hands over the stock itself, otherwise it is sold for USDC. */
export const sharePaymentTypes = { SharePayment: [...stockPaymentTypes.StockPayment, { name: 'inStock', type: 'bool' }] } as const;

export const voucherTypes = {
  Voucher: [
    { name: 'holder', type: 'address' }, { name: 'signer', type: 'address' }, { name: 'payee', type: 'address' },
    { name: 'amount', type: 'uint256' }, { name: 'fee', type: 'uint256' },
  ],
} as const;

export const receiptTypes = {
  Receipt: [
    { name: 'id', type: 'string' }, { name: 'paymentId', type: 'string' }, { name: 'rail', type: 'string' },
    { name: 'account', type: 'address' }, { name: 'agentId', type: 'uint256' }, { name: 'payee', type: 'address' },
    { name: 'amount', type: 'uint256' }, { name: 'fee', type: 'uint256' }, { name: 'ref', type: 'bytes32' },
    { name: 'txHash', type: 'bytes32' }, { name: 'issuedAt', type: 'uint256' },
  ],
} as const;

/** One trade on a desk with real money. The agent signs what goes in and the least that may come out. */
export const tradeTypes = { Trade: [{ name: 'market', type: 'address' }, { name: 'buy', type: 'bool' }, { name: 'amount', type: 'uint256' }, { name: 'minOut', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] } as const;
export interface TradeMessage { market: Address; buy: boolean; amount: bigint; minOut: bigint; nonce: bigint; deadline: bigint }
export const tradeTypedData = (chainId: number, desk: Address, message: TradeMessage) =>
  ({ domain: { name: 'Rovix Desk', version: '1', chainId, verifyingContract: desk }, types: tradeTypes, primaryType: 'Trade', message }) as const;

export interface PaymentMessage { agentId: bigint; payee: Address; amount: bigint; maxFee: bigint; nonce: bigint; deadline: bigint; ref: Hex }
export interface StockPaymentMessage extends PaymentMessage { stock: Address; maxIn: bigint }
export interface SharePaymentMessage extends StockPaymentMessage { inStock: boolean }
export interface VoucherMessage { holder: Address; signer: Address; payee: Address; amount: bigint; fee: bigint }

/** A receipt as it travels in JSON. `txHash` is zero for credit payments and AI calls, which settle later, many at a time. */
export interface Receipt {
  id: string; paymentId: string; rail: 'account' | 'credits' | 'stock' | 'models' | 'x402'; chainId: number;
  account: Address; agentId: string; payee: Address; amount: string; fee: string; ref: Hex; txHash: Hex; issuedAt: number;
  hash: Hex; signature: Hex; signer: Address;
}

export const paymentTypedData = (chainId: number, account: Address, message: PaymentMessage) =>
  ({ domain: { name: 'Rovix Account', version: '1', chainId, verifyingContract: account }, types: paymentTypes, primaryType: 'Payment', message }) as const;

export const stockPaymentTypedData = (chainId: number, account: Address, message: StockPaymentMessage) =>
  ({ domain: { name: 'Rovix Account', version: '1', chainId, verifyingContract: account }, types: stockPaymentTypes, primaryType: 'StockPayment', message }) as const;

export const sharePaymentTypedData = (chainId: number, vault: Address, message: SharePaymentMessage) =>
  ({ domain: { name: 'Rovix Vault', version: '1', chainId, verifyingContract: vault }, types: sharePaymentTypes, primaryType: 'SharePayment', message }) as const;

export const voucherTypedData = (chainId: number, reserve: Address, message: VoucherMessage) =>
  ({ domain: { name: 'Rovix Reserve', version: '1', chainId, verifyingContract: reserve }, types: voucherTypes, primaryType: 'Voucher', message }) as const;

export const receiptTypedData = (r: Omit<Receipt, 'hash' | 'signature' | 'signer'>) =>
  ({
    domain: { name: 'Rovix Receipt', version: '1', chainId: r.chainId }, types: receiptTypes, primaryType: 'Receipt',
    message: { id: r.id, paymentId: r.paymentId, rail: r.rail, account: r.account, agentId: BigInt(r.agentId), payee: r.payee, amount: BigInt(r.amount), fee: BigInt(r.fee), ref: r.ref, txHash: r.txHash, issuedAt: BigInt(r.issuedAt) },
  }) as const;

export const receiptHash = (r: Omit<Receipt, 'hash' | 'signature' | 'signer'>) => hashTypedData(receiptTypedData(r));

/** Ties a payment to the thing it pays for. */
export const refFor = (id: string): Hex => keccak256(stringToHex(id));

/** Leaves are hashed twice, so an inner node can never pass as a receipt. */
export const receiptLeaf = (hash: Hex): Hex => keccak256(hash);

const pair = (a: Hex, b: Hex) => keccak256(encodePacked(['bytes32', 'bytes32'], BigInt(a) < BigInt(b) ? [a, b] : [b, a]));

export function merkleTree(leaves: Hex[]) {
  const layers: Hex[][] = [leaves];
  while (layers[layers.length - 1].length > 1) {
    const l = layers[layers.length - 1], next: Hex[] = [];
    for (let i = 0; i < l.length; i += 2) next.push(i + 1 < l.length ? pair(l[i], l[i + 1]) : l[i]);
    layers.push(next);
  }
  return {
    root: layers[layers.length - 1][0],
    proof(index: number) {
      const out: Hex[] = [];
      for (const l of layers.slice(0, -1)) { const sib = l[index ^ 1]; if (sib) out.push(sib); index >>= 1; }
      return out;
    },
  };
}

export const verifyProof = (leaf: Hex, proof: Hex[], root: Hex) => proof.reduce((h, p) => pair(h, p), leaf) === root;

/** The text an agent signs to call the API. Covers the method, path, body and time. */
export const requestMessage = (method: string, path: string, body: string, timestamp: string) =>
  `Rovix API request\n${method.toUpperCase()} ${path}\n${keccak256(stringToHex(body))}\n${timestamp}`;
