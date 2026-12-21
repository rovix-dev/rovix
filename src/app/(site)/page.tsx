import Link from 'next/link';
import { Gate } from '@/components/gate';

const STEPS = [
  ['Open your account', 'Connect a wallet and confirm once. Only that wallet can withdraw or change anything.'],
  ['Set the limits', 'Add USDC, add an agent, and choose the most it can spend at once and in a day.'],
  ['Let it work', 'The agent pays for what it needs without asking. You see every payment, with a receipt.'],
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
        <div><h2 id="stops" className="d d2">A payment stops if</h2><p className="lede">Rovix checks first. For payments from your account, the contract on Base checks again before any money leaves.</p><p style={{ marginTop: 18 }}><Link className="link" href="/product">See how it all works</Link></p></div>
        <ul><li>It is over your limit</li><li>Today&rsquo;s budget is used up</li><li>You have not approved who it pays</li><li>Your agent did not sign it</li></ul>
      </section>
      <section className="sec bluef on-blue end" aria-labelledby="end">
        <h2 id="end" className="d d1">Give an agent ten dollars</h2>
        <div className="gate-go"><Link className="btn light" href="/app">Open an account</Link><Link className="btn" href="/developers">I am a developer</Link></div>
      </section>
    </>
  );
}
