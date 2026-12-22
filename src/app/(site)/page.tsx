import Link from 'next/link';
import { Gate } from '@/components/gate';

const STEPS = [
  ['Open your account', 'Connect your wallet. Only you can withdraw.'],
  ['Set the limits', 'Add USDC and choose how much your agent can spend.'],
  ['Let it work', 'It pays for what it needs. You see every payment.'],
];

export default function Home() {
  return (
    <>
      <Gate />
      <section className="sec paper" aria-labelledby="how">
        <h2 id="how" className="d d2">Three steps to a paying agent</h2>
        <ol className="steps">{STEPS.map(([t, b]) => <li key={t}><h3 className="d d3">{t}</h3><p className="lede">{b}</p></li>)}</ol>
      </section>
      <section className="sec ink stops" aria-labelledby="stops">
        <div><h2 id="stops" className="d d2">A payment stops if</h2><p className="lede">Every payment is checked before money leaves.</p><p style={{ marginTop: 18 }}><Link className="link" href="/product">See how it works</Link></p></div>
        <ul><li>It is over your limit</li><li>Today&rsquo;s budget is used up</li><li>You did not approve the seller</li><li>It did not come from your agent</li></ul>
      </section>
      <section className="sec bluef on-blue end" aria-labelledby="end">
        <h2 id="end" className="d d1">Give an agent ten dollars</h2>
        <div className="gate-go"><Link className="btn light" href="/app">Open account</Link></div>
      </section>
    </>
  );
}
