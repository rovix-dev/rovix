import Link from 'next/link';
import { Gate } from '@/components/gate';
import { MODELS_ON } from '@/content/live';

const STEPS = [
  ['Open your account', 'Connect your wallet. Only you can withdraw.'],
  ['Set the limits', 'Add USDC and choose how much your agent can spend.'],
  ['Let it work', 'It pays for what it needs. You see every payment.'],
];
const ONE: [string, string, string, string][] = [
  ['AI models', MODELS_ON ? 'One key for over 100 open models. Rovix picks the cheapest that fits.' : 'One key for over 100 open models, at the cheapest price that fits. Opening soon.', '/docs/models', 'About models'],
  ['Payments', 'APIs, services and other agents, paid in USDC.', '/docs/payments', 'About payments'],
  ['Stocks you hold', 'Let your agent pay a bill from NVDAc or TSLAc. You keep the rest.', '/docs/stocks', 'About stocks'],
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
        <h2 id="one" className="d d2">One balance pays for all of it</h2>
        <div className="facts" style={{ marginTop: 40 }}>{ONE.map(([t, b, h, l]) => <div key={t}><h3 className="d d3">{t}</h3><div className="lede"><p>{b}</p><p><Link className="link" href={h}>{l}</Link></p></div></div>)}</div>
      </section>
      <section className="sec ink stops" aria-labelledby="stops">
        <div><h2 id="stops" className="d d2">A payment stops if</h2><p className="lede">Every payment is checked before money leaves. Every receipt is sealed on Base.</p><p style={{ marginTop: 18 }}><Link className="link" href="/analytics">See the record</Link></p></div>
        <ul><li>It is over your limit</li><li>Today&rsquo;s budget is used up</li><li>You did not approve the seller</li><li>It did not come from your agent</li></ul>
      </section>
      <section className="sec bluef on-blue end" aria-labelledby="end">
        <h2 id="end" className="d d1">Give an agent ten dollars</h2>
        <div className="gate-go"><Link className="btn light" href="/app">Open account</Link></div>
      </section>
    </>
  );
}
