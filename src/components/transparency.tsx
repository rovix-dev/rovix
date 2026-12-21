'use client';
import { useEffect, useState } from 'react';
import { formatUsd } from '@/lib/money';

/** Live figures from the contracts and ledger. Shows nothing it cannot read. */
export function Transparency() {
  const [d, set] = useState<any>(), [state, setState] = useState<'loading' | 'off' | 'error' | 'ok'>('loading');
  useEffect(() => {
    let on = true;
    fetch('/api/v1/transparency').then(async (r) => { if (!on) return; if (r.ok) { set(await r.json()); setState('ok'); } else setState(r.status === 503 ? 'off' : 'error'); }).catch(() => on && setState('error'));
    return () => { on = false; };
  }, []);
  if (state === 'off') return <p className="lede">Nothing to report yet. These figures appear once the Rovix contracts are connected to this site.</p>;
  if (state === 'error') return <p className="lede">The figures could not be loaded. Reload the page to try again.</p>;
  const rows: [string, string | undefined][] = [
    ['Payment fees', d?.revenue.payments], ['Credit redemption fees', d?.revenue.redemptions], ['Conversion spreads', d?.revenue.conversions], ['Total collected', d?.revenue.total], ['Costs taken out', d?.revenue.deducted], ['Net revenue', d?.revenue.net],
    ['Set aside to buy and burn', d?.revenue.buybackWaiting], ['Set aside for liquidity', d?.revenue.liquidityWaiting], ['Credits owed', d?.reserve.owed], ['USDC held for credits', d?.reserve.held],
  ];
  return (
    <div>
      <table className="rows" aria-busy={state === 'loading'}><caption className="sr">Revenue and reserves</caption><tbody>{rows.map(([k, v]) => <tr key={k}><th scope="row">{k}</th><td className="num">{v === undefined ? <span className="skel" /> : formatUsd(v)}</td></tr>)}</tbody></table>
      <p className="m" style={{ marginTop: 16, minHeight: 22 }}>{d ? `${d.network}${d.testnet ? ', not real money' : ''}. Read ${new Date(d.at).toLocaleTimeString()}.` : ''}</p>
    </div>
  );
}
