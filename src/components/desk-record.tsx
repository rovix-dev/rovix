'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { formatCents } from '@/lib/money';
import { ValueLine, percent } from './value-line';

/** A practice desk its owner made public. It says what it is before anything else, so nobody takes it for real money. */
export function DeskRecord({ id }: { id: string }) {
  const [d, set] = useState<any>(), [gone, setGone] = useState(false);
  useEffect(() => { fetch(`/api/v1/trade/public/${encodeURIComponent(id)}`).then(async (r) => (r.ok ? set(await r.json()) : setGone(true))).catch(() => setGone(true)); }, [id]);
  if (gone) return <header className="page-top"><h1 className="d d1">No public desk here</h1><p className="lede">Its owner may have made it private. <Link className="link" href="/analytics">See the record</Link></p></header>;
  const units = (u: string) => (Number(u) / 1e8).toLocaleString(undefined, { maximumSignificantDigits: 6 });
  return <>
    <header className="page-top"><h1 className="d d1">{d?.name ?? <span className="skel" />}</h1><p className="lede">{!d ? '\u00a0' : d.practice ? 'Practice. The prices are live and the money is pretend.' : 'Real money, traded on Base inside limits its owner set.'}</p></header>
    <section className="sec paper split" aria-labelledby="how"><div><h2 id="how" className="d d2">How it does</h2>{d && <p className="lede" style={{ marginTop: 18 }}>{d.plan === 'agent' ? 'The agent decides' : d.planName}{d.market && `, ${d.market}`}. {d.practice ? `Started with ${formatCents(d.start)} on` : 'Since'} {new Date(d.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}.</p>}</div>
      {!d ? <span className="skel" /> : <div><ValueLine values={d.values} start={d.practice ? d.start : '0'} label={d.practice ? 'Value each day' : 'Made or lost by each day'} /><table className="rows"><tbody><tr><th scope="row">Worth now</th><td className="num">{formatCents(d.value)}</td></tr><tr><th scope="row">{d.made[0] === '-' ? 'Lost' : 'Made'}</th><td className="num">{formatCents(d.made.replace('-', ''))}, {percent(d.returnBps)}</td></tr><tr><th scope="row">Trades shown</th><td className="num">{d.fills.length}</td></tr></tbody></table></div>}
    </section>
    {!!d?.fills.length && <section className="sec split" aria-labelledby="trades"><h2 id="trades" className="d d2">Latest trades</h2><div className="scroll" tabIndex={0}><table className="rows"><thead><tr><th scope="col">Trade</th><th scope="col">When</th><th scope="col" className="num">Amount</th></tr></thead><tbody>{d.fills.slice(0, 20).map((f: any) => <tr key={f.id}><th scope="row">{f.side === 'buy' ? 'Bought' : 'Sold'} {units(f.units)} {f.market}</th><td>{new Date(f.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</td><td className="num">{formatCents(f.usd)}</td></tr>)}</tbody></table></div></section>}
  </>;
}
