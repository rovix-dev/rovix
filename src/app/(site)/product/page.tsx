import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Product', description: 'Agent accounts, spending limits, payments, credits, receipts and settlement on Base.' };
const FACTS: [string, string, string, string][] = [
  ['An account you own', 'Only your wallet controls it. Rovix cannot take your money or change a limit.', '/docs/accounts', 'About accounts'],
  ['Agents with their own keys', 'Each agent gets its own key and its own money. Pause or close one at any time.', '/docs/agents', 'About agents'],
  ['Limits in the contract', 'Choose how much an agent can spend, and who it can pay.', '/docs/spending-controls', 'About limits'],
  ['Books that balance', 'Rovix checks its records against the chain. If they differ, payments stop.', '/docs/security', 'How we check'],
  ['A receipt for everything', 'Every payment gets a signed receipt anyone can check.', '/docs/receipts', 'About receipts'],
];

export default function Product() {
  // One thousand small payments, drawn as one thousand strokes.
  const strokes = Array.from({ length: 1000 }, (_, i) => `M${((i % 200) * 3 + 1).toFixed(0)} ${Math.floor(i / 200) * 26 + 2}v20`).join('');
  return (
    <>
      <header className="page-top"><h1 className="d d1">The money side of an autonomous agent</h1><p className="lede">Your agent does the work. Rovix lets it pay, within your limits.</p></header>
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
          {[['Withdraw money', 'Yes', 'Never', 'Never'], ['Set or raise a limit', 'Yes', 'Never', 'Never'], ['Sign a payment', 'No need', 'Within limits', 'Never'], ['Submit a signed payment', 'Yes', 'Yes', 'Yes'], ['Pause an agent', 'Yes', 'Never', 'If the books do not match'], ['Pause every payment', 'Your account', 'Never', 'In an emergency'], ['Block a withdrawal', 'n/a', 'Never', 'Never']].map((r) => <tr key={r[0]}><th scope="row">{r[0]}</th><td>{r[1]}</td><td>{r[2]}</td><td>{r[3]}</td></tr>)}
        </tbody></table></div>
      </section>
      <section className="sec bluef on-blue end"><h2 className="d d2">Give an agent ten dollars</h2><div className="gate-go"><Link className="btn light" href="/app">Open account</Link></div></section>
    </>
  );
}
