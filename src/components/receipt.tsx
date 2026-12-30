'use client';
import { useEffect, useState } from 'react';
import { receiptLeaf, verifyProof, verifyReceipt, type Receipt } from '@rovix/sdk';
import { formatUsd } from '@/lib/money';
import { NETWORKS } from '@/lib/network';

/** Checked in the visitor's own browser, rather than taking the server's word for it. */
export function ReceiptView({ id }: { id: string }) {
  const [r, setR] = useState<Receipt>(), [about, setAbout] = useState<{ topUp?: boolean; seller?: string | null; paidAt?: string }>({}), [used, setUsed] = useState<{ model: string; inputTokens: number; outputTokens: number } | null>(null), [state, set] = useState({ error: '', signed: '', anchored: '' });
  useEffect(() => {
    (async () => {
      try {
        const [res, health] = await Promise.all([fetch(`/api/v1/receipts/${encodeURIComponent(id)}`), fetch('/api/v1/health').then((x) => x.json())]);
        const data = await res.json();
        if (!res.ok) return set((s) => ({ ...s, error: data.error?.code === 'not_found' ? 'There is no receipt with this ID.' : data.error?.message ?? 'The receipt could not be loaded.' }));
        setR(data.receipt); setUsed(data.call); setAbout({ topUp: data.topUp, seller: data.seller, paidAt: data.paidAt });
        const signed = await verifyReceipt(data.receipt, health.receiptSigner);
        set({ error: '', signed: signed ? 'Yes, checked in your browser' : 'No. Do not rely on this receipt', anchored: data.anchor ? (verifyProof(receiptLeaf(data.receipt.hash), data.anchor.proof, data.anchor.root) ? `Yes, in batch ${data.anchor.batch}` : 'The proof does not match') : 'Waiting for this hour\u2019s seal' });
      } catch { set((s) => ({ ...s, error: 'The receipt could not be loaded. Check your connection and reload.' })); }
    })();
  }, [id]);
  if (state.error) return <p className="lede" role="alert">{state.error}</p>;
  const net = r && NETWORKS[r.chainId], wait = <span className="skel" />, time = (t: string | number) => new Date(t).toLocaleString();
  const main: [string, React.ReactNode][] = [...(used ? [['For', used.model] as [string, React.ReactNode]] : []), ...(about.topUp ? [['For', 'A top-up of the agent\u2019s own wallet. What it bought has its own receipt'] as [string, React.ReactNode]] : []), ...(about.seller ? [['To', new URL(about.seller).host] as [string, React.ReactNode]] : []), [about.topUp ? 'Moved' : 'Paid', r ? formatUsd(r.amount) : wait], ['Fee', r ? formatUsd(r.fee) : wait], ['When', r ? time(about.paidAt ?? r.issuedAt * 1000) : wait], ['Genuine', state.signed || wait]];
  const rows: [string, React.ReactNode][] = [
    [about.topUp ? 'Agent\u2019s wallet' : about.seller ? 'Seller\u2019s address' : 'To', r ? r.payee : wait], ...(about.seller ? [['Service', `${about.seller}, as the agent named it`] as [string, React.ReactNode]] : []), ['From account', r ? `${r.account}, agent ${r.agentId}` : wait], ['Paid with', r ? ({ account: 'Account balance', credits: 'Credits', stock: 'A tokenized stock', models: 'Account balance', x402: 'The agent\u2019s own wallet' })[r.rail] : wait],
    ...(used ? [['Tokens', `${used.inputTokens.toLocaleString()} in, ${used.outputTokens.toLocaleString()} out`] as [string, React.ReactNode]] : []), ['Network', net ? net.name : wait], ['Transaction', r ? (r.rail === 'credits' ? 'Settled with others when the provider collects' : r.rail === 'models' ? 'Settled with other AI calls' : net?.explorer ? <a href={`${net.explorer}/tx/${r.txHash}`}>{r.txHash}</a> : r.txHash) : wait], ['Recorded on Base', state.anchored || wait], ['Receipt made', r ? time(r.issuedAt * 1000) : wait], ['Receipt ID', id],
  ];
  const table = (of: [string, React.ReactNode][]) => <table className="rows m-in receipt"><tbody>{of.map(([k, v]) => <tr key={k}><th scope="row">{k}</th><td className="m" style={{ overflowWrap: 'anywhere' }}>{v}</td></tr>)}</tbody></table>;
  return <div style={{ maxWidth: 820 }}>{table(main)}<details className="fold"><summary>Details</summary><div>{table(rows)}</div></details></div>;
}
