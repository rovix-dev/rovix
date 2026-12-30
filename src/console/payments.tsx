'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { CATEGORY_NAMES, type Category } from '@/lib/policy';
import { CallTable } from './models';
import { call, useLoad, useRovix } from './state';
import { shares } from './use-stocks';
import { Addr, Dialog, Empty, Fold, Skeleton, Tag, short, usd, when } from './ui';

interface P { id: string; agentName: string; payee: string; payeeName: string | null; serviceName: string | null; category: Category | null; amount: string; fee: string; total: string; refunded: string; rail: string; status: string; failure: { message: string } | null; txHash: string | null; receiptId: string | null; stock: { symbol: string; spent: string | null; inStock: boolean } | null; direct: boolean; topUp?: boolean; url?: string | null; createdAt: string; settledAt: string | null }

export function Payments() {
  const { data } = useRovix(), [agent, setAgent] = useState(''), [status, setStatus] = useState(''), [ai, setAi] = useState(false), both = data!.agents.some((a) => a.aiCalls > 0);
  return <><div className="head"><h1 className="d d2">Payments</h1><a className="btn small quiet" href="/api/v1/payments/export">Download CSV</a></div>
    {both && <div className="seg" role="radiogroup" aria-label="What to show">{([[false, 'Payments'], [true, 'AI calls']] as const).map(([v, t]) => <button key={t} type="button" role="radio" aria-checked={ai === v} onClick={() => setAi(v)}>{t}</button>)}</div>}
    <div className="filters"><label><span>Agent</span><select value={agent} onChange={(e) => setAgent(e.target.value)}><option value="">All agents</option>{data!.agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
      {!ai && <label><span>Status</span><select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Any</option><option value="settled">Paid</option><option value="accepted">Paid, in credits</option><option value="submitted">Settling</option><option value="failed">Not paid</option><option value="refunded">Refunded</option></select></label>}</div>
    {ai ? <CallTable agent={agent} /> : <PaymentTable agent={agent} status={status} />}</>;
}

export function PaymentTable({ agent = '', status = '', limit = 50 }: { agent?: string; status?: string; limit?: number }) {
  const q = `/payments?limit=${limit}&agent=${agent}&status=${status}`, { data, error } = useLoad<{ payments: P[] }>(q), [more, setMore] = useState<P[]>([]), [end, setEnd] = useState(false), [open, setOpen] = useState<P | null>(null);
  useEffect(() => { setMore([]); setEnd(false); }, [q]);
  if (error && !data) return <p className="err" role="alert">{error}</p>;
  if (!data) return <Skeleton rows={6} />;
  const rows = [...data.payments, ...more.filter((m) => !data.payments.some((p) => p.id === m.id))];
  if (!rows.length) return <Empty title={agent || status ? 'Nothing matches' : 'No payments yet'}><p>{agent || status ? 'Try a different filter.' : 'They appear here as your agents spend.'} {!agent && !status && <Link href="/docs/sdk">See how an agent pays</Link>}</p></Empty>;
  return <><ul className="pays">{rows.map((p) => <li key={p.id}><button type="button" onClick={() => setOpen(p)}><span className="pay-who"><b>{title(p)}</b><span>{agent ? when(p.createdAt) : `${p.agentName}, ${when(p.createdAt)}`}</span></span>{p.status !== 'settled' && p.status !== 'accepted' && <Tag s={p.status} />}<span className="m pay-amt">{usd(p.amount)}</span></button></li>)}</ul>
    {!end && limit === 50 && rows.length >= 50 && <button type="button" className="btn small quiet" style={{ marginTop: 18 }} onClick={async () => { const r = await call<{ payments: P[] }>('GET', `${q}&before=${encodeURIComponent(rows.at(-1)!.createdAt)}`); setMore([...more, ...r.payments]); if (r.payments.length < 50) setEnd(true); }}>Show older payments</button>}
    {open && <PaymentDialog p={open} onClose={() => setOpen(null)} />}</>;
}

const title = (p: P) => (p.rail === 'models' ? 'AI models' : p.topUp ? 'Top-up for x402 calls' : p.serviceName ?? p.payeeName ?? short(p.payee));
const PAID_FROM: Record<string, string> = { account: 'Account', credits: 'Credits', models: 'Account, for many AI calls at once', own: 'The agent\u2019s own wallet' };
const Rows = ({ of }: { of: (false | null | undefined | '' | [string, React.ReactNode])[] }) => <table className="rows"><tbody>{(of.filter(Boolean) as [string, React.ReactNode][]).map(([k, v]) => <tr key={k}><th scope="row">{k}</th><td>{v}</td></tr>)}</tbody></table>;

function PaymentDialog({ p, onClose }: { p: P; onClose(): void }) {
  const { data } = useLoad<{ entries: { id: string; type: string; lines: { account: string; amount: string }[] }[] }>(p.rail === 'own' || p.stock ? null : `/account/ledger?payment=${p.id}`), { data: d } = useRovix();
  const name = (a: string) => { const [k, x, y] = a.split(':'); const g = d!.agents.find((z) => z.id === x)?.name ?? 'Agent'; return k === 'agent' ? (y === 'ai' ? `${g}, used on AI` : y ? `${g}, being paid` : g) : k === 'vault' ? 'USDC in your account' : k === 'credits' ? (y ? 'Agent credits' : 'Free credits') : k === 'owed' ? 'Owed to the provider' : k === 'reserve' ? 'Credit reserve' : k === 'revenue' || k === 'income' || k === 'fees' ? (k === 'revenue' ? 'Rovix revenue contract' : 'Rovix fees') : k === 'free' ? 'Free money' : a; };
  // A stock never passes through the USDC books, so what it paid is laid out from the payment itself.
  const total = BigInt(p.amount) + BigInt(p.fee), fromStock: [string, bigint, bigint][] = !p.stock || p.status !== 'settled' ? [] : [[p.stock.inStock ? `Your ${p.stock.symbol}` : `Your ${p.stock.symbol}, sold`, 0n, total], ...(p.rail === 'models' ? [['Rovix, for AI', total, 0n] as [string, bigint, bigint]] : [[p.topUp ? `${p.agentName}\u2019s own wallet` : title(p), BigInt(p.amount), 0n], ['Rovix fee', BigInt(p.fee), 0n]] as [string, bigint, bigint][])];
  const lines: [string, bigint, bigint][] | undefined = p.stock ? fromStock : data && [...data.entries].reverse().flatMap((e) => e.lines.map((l): [string, bigint, bigint] => { const n = BigInt(l.amount); return [name(l.account), n > 0n ? n : 0n, n < 0n ? -n : 0n]; }));
  return <Dialog title={p.rail === 'models' ? 'AI models' : p.topUp ? 'Top-up for x402 calls' : p.serviceName ?? p.payeeName ?? 'Payment'} onClose={onClose} wide>
    {p.topUp && <p style={{ marginBottom: 14 }}>This moved money to {p.agentName}&rsquo;s own wallet. What it bought from there is listed on its own, with the seller.</p>}
    <Rows of={[['Status', <Tag key="s" s={p.status} />], p.failure && ['Why', p.failure.message], ['Amount', usd(p.amount)], ['Fee', usd(p.fee)], p.refunded !== '0' && ['Refunded', usd(p.refunded)], ['Agent', p.agentName], ['When', when(p.createdAt)], p.receiptId && ['Receipt', <Link key="r" href={`/receipt/${p.receiptId}`}>Open receipt</Link>]]} />
    <Fold title="Details"><Rows of={[[p.topUp ? 'Moved to' : 'Paid to', <Addr key="a" value={p.payee} />], p.url && ['Service', <span key="u" style={{ overflowWrap: 'anywhere' }}>{p.url}, as the agent named it</span>], p.category && ['Type', CATEGORY_NAMES[p.category]], ['Paid from', p.stock ? `${p.stock.spent ? shares(p.stock.spent) : 'Some'} ${p.stock.symbol}, ${p.stock.inStock ? 'handed over as it is' : 'sold for it'}` : PAID_FROM[p.rail]], p.direct && ['Sent', 'By the agent itself, not through Rovix'], p.settledAt && ['Finished', when(p.settledAt)], p.txHash && ['Transaction', <Addr key="t" value={p.txHash} kind="tx" />]]} />
      {p.rail !== 'own' && lines?.length !== 0 && <h3 className="d" style={{ margin: '28px 0 8px', fontSize: 24 }}>Where the money moved</h3>}
      {p.rail === 'own' || lines?.length === 0 ? null : !lines ? <Skeleton rows={3} /> : <table className="rows"><thead><tr><th scope="col">Account</th><th scope="col" className="num">In</th><th scope="col" className="num">Out</th></tr></thead><tbody>{lines.map(([who, into, out], i) => <tr key={i}><td>{who}</td><td className="num">{into ? usd(into) : ''}</td><td className="num">{out ? usd(out) : ''}</td></tr>)}</tbody></table>}</Fold>
  </Dialog>;
}
