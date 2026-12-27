import type { Metadata } from 'next';
import Link from 'next/link';
import { MODELS_ON } from '@/content/live';

export const metadata: Metadata = { title: 'Product', description: 'One balance for AI agents on Base: AI models, payments, stocks and a public record.' };
const FACTS: [string, string, string, string][] = [
  ['One balance', MODELS_ON ? 'One key for every AI model, and one pot of USDC for everything else your agent buys.' : 'One pot of USDC for everything your agent buys. One key for every AI model opens soon.', '/docs/models', 'About models'],
  ['Limits only you can change', 'Set how much each agent can spend, and who it can pay. The contract on Base enforces it.', '/docs/spending-controls', 'About limits'],
  ['Holdings that pay their way', 'An agent can settle a bill from a stock you hold. Just enough is sold, in the same transaction.', '/docs/stocks', 'About stocks'],
  ['A record on Base', 'Every AI call and payment gets a signed receipt, sealed on Base every hour.', '/analytics', 'See the record'],
  ['A name of its own', 'Make an agent public and it gets an ERC-8004 identity, with a statement for each day it is used.', '/docs/record', 'About public agents'],
  ['Inside Claude and ChatGPT', 'Ask how your agents are doing, or pause one, without leaving the chat.', '/docs/mcp', 'How to connect'],
];
const NEXT: [string, string][] = [
  ['Earn', 'Deposit USDC or stocks into lending vaults on Base. Keep your position while the yield pays for AI.'],
  ['Trade', 'Agents that trade inside hard limits, with paper trading first and a public track record.'],
];

export default function Product() {
  // One thousand small payments, drawn as one thousand strokes.
  const strokes = Array.from({ length: 1000 }, (_, i) => `M${((i % 200) * 3 + 1).toFixed(0)} ${Math.floor(i / 200) * 26 + 2}v20`).join('');
  return (
    <>
      <header className="page-top"><h1 className="d d1">The money agents spend, the record they earn</h1><p className="lede">Rovix is the account layer for AI agents on Base.</p></header>
      <section className="sec paper" style={{ paddingTop: 0 }} aria-label="What Rovix does"><div className="facts" style={{ borderTop: 0 }}>
        {FACTS.map(([t, body, href, link]) => <div key={t}><h2 className="d d3">{t}</h2><div className="lede"><p>{body}</p><p><Link className="link" href={href}>{link}</Link></p></div></div>)}
      </div></section>
      <section className="two paper" aria-label="Two ways to pay">
        <div>
          <h2 className="d d2">Pay from the account</h2>
          <svg viewBox="0 0 600 128" role="img" aria-label="One payment, one transaction"><path d="M0 64H372" stroke="currentColor" strokeWidth="20" /><circle cx="470" cy="64" r="58" fill="var(--blue)" /></svg>
          <p className="lede">One payment, one transaction. USDC goes straight to the seller.</p>
          <dl className="m"><dt>Good for</dt><dd>Five cents and up</dd><dt>Limits kept by</dt><dd>The contract and Rovix</dd><dt>Fee</dt><dd>1.5% at most</dd></dl>
        </div>
        <div className="bluef on-blue">
          <h2 className="d d2">Pay with credits</h2>
          <svg viewBox="0 0 600 128" role="img" aria-label="One thousand payments, one transaction"><path d={strokes} stroke="currentColor" strokeWidth="1.5" /></svg>
          <p className="lede">Many tiny payments, settled in one transaction.</p>
          <dl className="m"><dt>Good for</dt><dd>Fractions of a cent</dd><dt>Limits kept by</dt><dd>Rovix, up to the credits you give</dd><dt>Backing</dt><dd>One USDC held for every credit</dd></dl>
        </div>
      </section>
      <section className="sec ink split" aria-labelledby="who">
        <h2 id="who" className="d d2">Who can do what</h2>
        <div className="scroll" tabIndex={0}><table className="rows"><thead><tr><th scope="col">Action</th><th scope="col">You</th><th scope="col">Agent</th><th scope="col">Rovix</th></tr></thead><tbody>
          {[['Withdraw money', 'Yes', 'Never', 'Never'], ['Set or raise a limit', 'Yes', 'Never', 'Never'], ['Sign a payment', 'No need', 'Within limits', 'Never'], ['Submit a signed payment', 'Yes', 'Yes', 'Yes'], ['Charge for AI use', 'n/a', 'Never', 'Only if you allow it'], ['Pause an agent', 'Yes', 'Never', 'If the books do not match'], ['Pause every payment', 'Yours', 'Never', 'In an emergency'], ['Block a withdrawal', 'n/a', 'Never', 'Never']].map((r) => <tr key={r[0]}><th scope="row">{r[0]}</th><td>{r[1]}</td><td>{r[2]}</td><td>{r[3]}</td></tr>)}
        </tbody></table></div>
      </section>
      <section className="sec paper" aria-labelledby="next"><h2 id="next" className="d d2">What comes next</h2><p className="lede" style={{ marginTop: 18 }}>Planned. None of this is open yet.</p>
        <div className="facts" style={{ marginTop: 40 }}>{NEXT.map(([t, b]) => <div key={t}><h3 className="d d3">{t}</h3><div className="lede"><p>{b}</p></div></div>)}</div>
      </section>
      <section className="sec bluef on-blue end"><h2 className="d d2">Give an agent ten dollars</h2><div className="gate-go"><Link className="btn light" href="/app">Open account</Link></div></section>
    </>
  );
}
