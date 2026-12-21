import type { Metadata } from 'next';
import Link from 'next/link';
import { Transparency } from '@/components/transparency';

export const metadata: Metadata = { title: 'Token', description: 'How $TOKEN connects to fees Rovix actually collects. You never need it to use Rovix.' };

export default function Token() {
  return (
    <>
      <header className="page-top"><h1 className="d d1">You never need the token</h1><p className="lede">Accounts, agents, payments and credits all work without it, forever. $TOKEN is a working name. It has not launched, it has no address, and anything using our name today is not ours.</p></header>
      <section className="sec paper" aria-labelledby="split"><h2 id="split" className="d d2">Where fees go</h2>
        <p className="lede" style={{ marginTop: 18 }}>Only fees Rovix has collected count, after recorded costs. The split is fixed in the contract.</p>
        <div className="bar100" role="img" aria-label="80 percent to buy and burn, 20 percent to liquidity"><div><span>Buy $TOKEN on the market and burn it</span><b>80%</b></div><div><span>Liquidity</span><b>20%</b></div></div>
        <p style={{ marginTop: 24, maxWidth: '42em' }}>The 20% goes to a $TOKEN and NVDAc pool that the protocol owns. Pools can lose value as prices move, and this one does not put a floor under any price. Until the token exists, both shares wait in the revenue contract.</p>
      </section>
      <section className="sec split" aria-labelledby="tiers"><div><h2 id="tiers" className="d d2">Holding it lowers your fee</h2><p className="lede" style={{ marginTop: 18 }}>No staking and no lockup. Rovix reads the balance of the wallet that owns the account, and uses the lowest balance from the last 24 hours, so borrowing tokens for a minute does nothing.</p></div>
        <table className="rows"><thead><tr><th scope="col">Tier</th><th scope="col">Holding needed</th><th scope="col" className="num">Payment fee</th></tr></thead><tbody>{[['Standard', 'None', '1.50%'], ['Tier 1', 'To be set', '1.00%'], ['Tier 2', 'To be set', '0.50%'], ['Tier 3', 'To be set', '0.00%']].map((r) => <tr key={r[0]}><th scope="row">{r[0]}</th><td>{r[1]}</td><td className="num">{r[2]}</td></tr>)}</tbody></table>
      </section>
      <section className="sec ink split" aria-labelledby="live"><div><h2 id="live" className="d d2">The real numbers</h2><p className="lede" style={{ marginTop: 18 }}>Read from the contracts and the ledger when you open this page.</p></div><Transparency /></section>
      <section className="sec paper split" aria-labelledby="never"><h2 id="never" className="d d2">What it will never buy</h2><div className="prose"><p className="lede">Holding $TOKEN does not change an agent&rsquo;s record, a provider&rsquo;s standing, or the order services are listed in. Those come from real activity.</p><p>Nothing here is an offer or investment advice.</p><p><Link className="link" href="/docs/status">What is built so far</Link></p></div></section>
    </>
  );
}
