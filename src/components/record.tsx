'use client';
import { useEffect, useState } from 'react';
import { formatUsd } from '@/lib/money';
import { NETWORKS } from '@/lib/network';

const KIND: Record<string, string> = { account: 'Payment', credits: 'Payment, in credits', stock: 'Payment', models: 'AI call', x402: 'x402 call' };
const when = (d: string) => new Date(d).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** The public record, read live. An empty one says so instead of showing an example. */
export function Record() {
  const [d, set] = useState<any>(), [state, setState] = useState<'loading' | 'off' | 'error' | 'ok'>('loading');
  useEffect(() => {
    let on = true;
    const look = () => fetch('/api/v1/record').then(async (r) => { if (!on) return; if (r.ok) { set(await r.json()); setState('ok'); } else setState((s) => (s === 'ok' ? s : r.status === 503 ? 'off' : 'error')); }).catch(() => on && setState((s) => (s === 'ok' ? s : 'error')));
    void look(); const t = setInterval(() => { if (document.visibilityState === 'visible') void look(); }, 30_000);
    return () => { on = false; clearInterval(t); };
  }, []);
  if (state === 'off' || state === 'error') return <section className="sec paper"><p className="lede">{state === 'off' ? 'Nothing to show yet. The record starts once this site is connected to Base.' : 'The record could not be loaded. Reload the page to try again.'}</p></section>;
  const explorer = NETWORKS[8453].name === d?.network ? NETWORKS[8453].explorer : null, n = (v?: number) => (v === undefined ? <span className="skel" /> : v.toLocaleString()), usd = (v?: string) => (v === undefined ? <span className="skel" /> : formatUsd(v));
  const link = (tx: string) => (explorer ? <a href={`${explorer}/tx/${tx}`} target="_blank" rel="noreferrer">Open</a> : 'Local chain');
  return (
    <>
      <section className="sec paper split" aria-labelledby="sofar"><h2 id="sofar" className="d d2">So far</h2>
        <table className="rows" aria-busy={state === 'loading'}><tbody>
          {([['Agents with a record', n(d?.agents)], ['AI calls', n(d?.ai.calls)], ['Spent on AI', usd(d?.ai.spent)], ['Payments', n(d?.payments.count)], ['Paid out', usd(d?.payments.volume)], ['Paid from stocks', n(d?.payments.fromStocks)], ['Receipts', n(d?.receipts.count)], ['Sealed on Base', n(d?.receipts.sealed)]] as [string, React.ReactNode][]).map(([k, v]) => <tr key={k}><th scope="row">{k}</th><td className="num">{v}</td></tr>)}
        </tbody></table>
      </section>
      <section className="sec ink split" aria-labelledby="seals"><div><h2 id="seals" className="d d2">Sealed every hour</h2><p className="lede" style={{ marginTop: 18 }}>One fingerprint on Base covers every receipt of the hour. Change one receipt and it no longer matches.</p></div>
        {!d ? <span className="skel" /> : !d.seals.length ? <p className="lede">No seals yet. The first comes in the hour after the first receipt.</p> : <table className="rows"><thead><tr><th scope="col">When</th><th scope="col" className="num">Receipts</th><th scope="col" className="num">On Base</th></tr></thead><tbody>{d.seals.slice(0, 10).map((s: any) => <tr key={s.txHash}><th scope="row">{when(s.at)}</th><td className="num">{s.count.toLocaleString()}</td><td className="num">{link(s.txHash)}</td></tr>)}</tbody></table>}
      </section>
      <section className="sec paper split" aria-labelledby="latest"><div><h2 id="latest" className="d d2">Latest</h2><p className="lede" style={{ marginTop: 18 }}>What was paid for, never who paid. Only the owner has the receipt&rsquo;s link.</p></div>
        {!d ? <span className="skel" /> : !d.latest.length ? <p className="lede">Nothing yet.</p> : <table className="rows"><thead className="sr"><tr><th>What</th><th>When</th><th>Amount</th></tr></thead><tbody>{d.latest.map((x: any, i: number) => <tr key={i}><th scope="row">{x.model ?? (x.topUp ? `Top-up${x.stock ? ` from ${x.stock}` : ''}` : x.stock ? `Payment from ${x.stock}` : KIND[x.kind])}</th><td>{when(x.at)}</td><td className="num">{formatUsd(x.total)}</td></tr>)}</tbody></table>}
      </section>
    </>
  );
}
