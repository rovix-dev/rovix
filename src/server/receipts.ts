import { getAddress, zeroHash, type Hex } from 'viem';
import { merkleTree, receiptHash, receiptLeaf, receiptTypedData, type Receipt } from '@rovix/sdk';
import { newId, type Query } from './db';
import { env } from './env';
import { receiptSigner } from './chain';

/** Write and sign the receipt for a payment. One payment, one receipt. */
export async function issueReceipt(q: Query, paymentId: string): Promise<Receipt> {
  const [old] = await q('select data from receipts where payment_id = $1', [paymentId]);
  if (old) return old.data;
  const [p] = await q('select p.*, a.chain_id_num from payments p join agents a on a.id = p.agent_id where p.id = $1', [paymentId]);
  const body = {
    id: newId('rct'), paymentId, rail: p.rail, chainId: env().network.id, account: getAddress(p.account), agentId: p.chain_id_num.toString(), payee: getAddress(p.payee),
    amount: p.amount.toString(), fee: p.fee.toString(), ref: p.ref as Hex, txHash: (p.rail === 'account' ? p.tx_hash : zeroHash) as Hex, issuedAt: Math.floor(Date.now() / 1000),
  };
  const signer = receiptSigner();
  const receipt: Receipt = { ...body, hash: receiptHash(body), signature: await signer.signTypedData(receiptTypedData(body)), signer: signer.address };
  await q('insert into receipts (id, payment_id, data, hash) values ($1,$2,$3,$4)', [receipt.id, paymentId, JSON.stringify(receipt), receipt.hash]);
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
  return { receipt: r.data as Receipt, anchor, consumedAt: r.consumed_at as Date | null };
}
