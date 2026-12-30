import { getAddress, zeroHash, type Hex } from 'viem';
import { merkleTree, receiptHash, receiptLeaf, receiptTypedData, refFor, type Receipt } from '@rovix/sdk';
import { newId, type Query } from './db';
import { env } from './env';
import { getContracts, receiptSigner } from './chain';

/** Write and sign the receipt for a payment. One payment, one receipt. */
export async function issueReceipt(q: Query, paymentId: string): Promise<Receipt> {
  const [old] = await q('select data from receipts where payment_id = $1', [paymentId]);
  if (old) return old.data;
  const [p] = await q('select p.*, a.chain_id_num from payments p join agents a on a.id = p.agent_id where p.id = $1', [paymentId]);
  const body = {
    id: newId('rct'), paymentId, rail: p.rail === 'shares' ? 'stock' : p.rail, chainId: env().network.id, account: getAddress(p.account), agentId: p.chain_id_num.toString(), payee: getAddress(p.payee),
    amount: p.amount.toString(), fee: p.fee.toString(), ref: p.ref as Hex, txHash: (p.rail === 'credits' ? zeroHash : p.tx_hash) as Hex, issuedAt: Math.floor(Date.now() / 1000),
  };
  const signer = receiptSigner();
  const receipt: Receipt = { ...body, hash: receiptHash(body), signature: await signer.signTypedData(receiptTypedData(body)), signer: signer.address };
  await q('insert into receipts (id, payment_id, data, hash) values ($1,$2,$3,$4)', [receipt.id, paymentId, JSON.stringify(receipt), receipt.hash]);
  return receipt;
}

/** The receipt for something an agent bought from its own wallet, once Base shows it was paid. */
export async function issuePurchaseReceipt(q: Query, u: Record<string, any>, agentId: bigint): Promise<Receipt> {
  const body = { id: newId('rct'), paymentId: u.id as string, rail: 'x402' as const, chainId: env().network.id, account: getAddress(u.account), agentId: agentId.toString(), payee: getAddress(u.payee), amount: u.amount.toString(), fee: '0', ref: zeroHash as Hex, txHash: u.tx_hash as Hex, issuedAt: Math.floor(Date.now() / 1000) };
  const signer = receiptSigner(), receipt: Receipt = { ...body, hash: receiptHash(body), signature: await signer.signTypedData(receiptTypedData(body)), signer: signer.address };
  await q('insert into receipts (id, payment_id, data, hash) values ($1,$2,$3,$4)', [receipt.id, u.id, JSON.stringify(receipt), receipt.hash]);
  return receipt;
}

/** What an AI call used, hashed into its receipt so anyone holding both can check them. */
export const usageRef = (c: { model: string; inputTokens: number; outputTokens: number }): Hex => refFor(`${c.model}|${c.inputTokens}|${c.outputTokens}`);

/** The receipt for one AI call: who, how much, and a fingerprint of the model and token counts. */
export async function issueCallReceipt(q: Query, callId: string): Promise<Receipt> {
  const [c] = await q('select c.*, a.chain_id_num from ai_calls c join agents a on a.id = c.agent_id where c.id = $1', [callId]);
  const body = {
    id: newId('rct'), paymentId: callId, rail: 'models' as const, chainId: env().network.id, account: getAddress(c.account), agentId: c.chain_id_num.toString(), payee: getAddress((await getContracts()).revenue),
    amount: (c.price - c.fee).toString(), fee: c.fee.toString(), ref: usageRef({ model: c.model, inputTokens: c.input_tokens, outputTokens: c.output_tokens }), txHash: zeroHash as Hex, issuedAt: Math.floor(Date.now() / 1000),
  };
  const signer = receiptSigner(), receipt: Receipt = { ...body, hash: receiptHash(body), signature: await signer.signTypedData(receiptTypedData(body)), signer: signer.address };
  await q('insert into receipts (id, payment_id, data, hash) values ($1,$2,$3,$4)', [receipt.id, callId, JSON.stringify(receipt), receipt.hash]);
  return receipt;
}

export async function receiptWithProof(q: Query, id: string) {
  const [r] = await q('select * from receipts where id = $1', [id]);
  if (!r) return null;
  let anchor: { batch: number; root: Hex; proof: Hex[] } | null = null;
  if (r.batch !== null) {
    const rows = await q('select hash from receipts where batch = $1 order by position', [r.batch]);
    const tree = merkleTree(rows.map((x) => receiptLeaf(x.hash)));
    anchor = { batch: r.batch, root: tree.root, proof: tree.proof(r.position) };
  }
  const [call] = r.data.rail === 'models' ? await q('select model, input_tokens, output_tokens, created_at as at from ai_calls where id = $1', [r.payment_id]) : [];
  const [buy] = r.data.rail === 'x402' ? await q('select url, created_at as at from purchases where id = $1', [r.payment_id]) : [], [pay] = await q('select payee = signer as top_up, coalesce(settled_at, created_at) as at from payments where id = $1', [r.payment_id]);
  // The receipt can be made later than the payment, so the time of the payment is given on its own.
  return { topUp: !!pay?.top_up && r.data.rail !== 'credits', paidAt: ((call ?? buy ?? pay)?.at ?? r.created_at) as Date, seller: (buy?.url as string | null) ?? null, receipt: r.data as Receipt, anchor, consumedAt: r.consumed_at as Date | null, call: call ? { model: call.model as string, inputTokens: call.input_tokens as number, outputTokens: call.output_tokens as number } : null };
}
