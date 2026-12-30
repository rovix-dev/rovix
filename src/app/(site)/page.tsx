import Link from 'next/link';
import { Gate } from '@/components/gate';
import { MODELS_ON } from '@/content/live';

const STEPS = [
  ['Open your account', 'Connect your wallet. Only you can withdraw.'],
  ['Add a stock', 'Such as NVDAc, AAPLc or TSLAc. Choose how much your agent can spend.'],
  ['Let it work', 'In Claude, another app or your own code. You see every payment.'],
];
const ONE: [string, string, string, string][] = [
  ['Pay anyone in USDC', 'Just enough of your stock is sold for each bill. Works with APIs, tools and x402 services.', '/docs/stocks', 'How it works'],
  ['Pay in the stock itself', 'Sellers who take stock get shares, for a price set in dollars.', '/docs/providers#stocks', 'Take stock as payment'],
  ['AI models too', MODELS_ON ? 'One key for over 100 open models, paid from the same stock.' : 'One key for over 100 open models, paid from the same stock. Opening soon.', '/docs/models', 'About models'],
];

export default function Home() {
  return (
    <>
      <Gate />
      <section className="sec paper" aria-labelledby="how">
        <h2 id="how" className="d d2">Three steps to a paying agent</h2>
        <ol className="steps">{STEPS.map(([t, b]) => <li key={t}><h3 className="d d3">{t}</h3><p className="lede">{b}</p></li>)}</ol>
      </section>
      <section className="sec" aria-labelledby="one">
        <h2 id="one" className="d d2">One share, many bills</h2><p className="lede" style={{ marginTop: 18 }}>Coinbase&rsquo;s tokenized stocks are for eligible people outside the United States. USDC works too.</p>
        <div className="facts" style={{ marginTop: 40 }}>{ONE.map(([t, b, h, l]) => <div key={t}><h3 className="d d3">{t}</h3><div className="lede"><p>{b}</p><p><Link className="link" href={h}>{l}</Link></p></div></div>)}</div>
      </section>
      <section className="sec ink stops" aria-labelledby="stops">
        <div><h2 id="stops" className="d d2">A payment stops if</h2><p className="lede">Every payment is checked before money leaves. Every receipt is sealed on Base.</p><p style={{ marginTop: 18 }}><Link className="link" href="/analytics">See the record</Link></p></div>
        <ul><li>It is over your limit</li><li>Today&rsquo;s budget is used up</li><li>You did not approve the seller</li><li>It did not come from your agent</li></ul>
      </section>
      <section className="sec bluef on-blue end" aria-labelledby="end">
        <h2 id="end" className="d d1">Let a stock pay the bill</h2>
        <div className="gate-go"><Link className="btn light" href="/app">Open account</Link></div>
      </section>
    </>
  );
}
