import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Product', description: 'Agent accounts, spending limits, payments, credits, receipts and settlement on Base.' };
const FACTS: [string, React.ReactNode, string, string][] = [
  ['An account you own', <p key="a">Your USDC sits in a contract on Base that only your wallet controls. Rovix cannot withdraw it, change a limit or approve a payee. If our servers went away, you could still withdraw, and signed payments could still be submitted.</p>, '/docs/accounts', 'About accounts'],
  ['Agents with their own keys', <p key="b">Every agent has its own key, its own share of the money and its own history. One agent cannot reach another&rsquo;s money. Replace a key, pause an agent, or close it for good with a signature.</p>, '/docs/agents', 'About agents'],
  ['Limits written into the contract', <p key="c">Set the most an agent can spend in one payment, one day and thirty days, and who it can pay. The agent&rsquo;s signature is worthless outside them. Limits by type of service are kept by Rovix.</p>, '/docs/spending-controls', 'About limits'],
  ['Payments without approval clicks', <p key="d">The agent signs, Rovix checks and holds the money, and the payment settles. If anything fails, the money goes back to the agent&rsquo;s share. Sending the same payment twice charges once.</p>, '/docs/payments', 'How a payment runs'],
  ['Credits for tiny, constant spending', <p key="e">Swap USDC for credits, one for one. Agents spend them with no transaction per call, and providers collect the total in USDC. Swap unused credits back at any time for a 2% fee.</p>, '/docs/credits', 'About credits'],
  ['Books that balance', <p key="f">Each movement is a double entry that can be added but never edited. Rovix keeps comparing its ledger with the chain. If the two disagree, payments stop until someone finds out why.</p>, '/docs/security', 'How we check'],
  ['A receipt for everything', <p key="g">Each payment gets a signed receipt that anyone can verify, and batches of receipts are anchored on Base so they cannot be rewritten later.</p>, '/docs/receipts', 'About receipts'],
  ['Money in from stocks', <p key="h">Sell Coinbase-issued NVDAc or ANTc for USDC, straight into the account, with the price, spread and minimum shown first. This part is built and not switched on yet.</p>, '/docs/tokenized-assets', 'About tokenized stocks'],
];

export default function Product() {
  // One thousand small payments, drawn as one thousand strokes.
  const strokes = Array.from({ length: 1000 }, (_, i) => `M${((i % 200) * 3 + 1).toFixed(0)} ${Math.floor(i / 200) * 26 + 2}v20`).join('');
  return (
    <>
      <header className="page-top"><h1 className="d d1">The money side of an autonomous agent</h1><p className="lede">Agents can already research, write code and call services. Rovix is how they pay for it, with you holding the limits.</p></header>
      <section className="sec paper" style={{ paddingTop: 0 }} aria-label="What Rovix does"><div className="facts" style={{ borderTop: 0 }}>
        {FACTS.map(([t, body, href, link]) => <div key={t}><h2 className="d d3">{t}</h2><div className="lede">{body}<p><Link className="link" href={href}>{link}</Link></p></div></div>)}
      </div></section>
      <section className="two paper" aria-label="Two ways to pay">
        <div>
          <h2 className="d d2">Pay from the account</h2>
          <svg viewBox="0 0 600 128" role="img" aria-label="One payment, one transaction"><path d="M0 64H372" stroke="currentColor" strokeWidth="20" /><circle cx="470" cy="64" r="58" fill="var(--blue)" /></svg>
          <p className="lede">One payment, one transaction. USDC goes straight from the account to the payee and settles in seconds.</p>
          <dl className="m"><dt>Good for</dt><dd>Five cents and up</dd><dt>Limits kept by</dt><dd>The contract and Rovix</dd><dt>Fee</dt><dd>1.5% at most</dd></dl>
        </div>
        <div className="bluef on-blue">
          <h2 className="d d2">Pay with credits</h2>
          <svg viewBox="0 0 600 128" role="img" aria-label="One thousand payments, one transaction"><path d={strokes} stroke="currentColor" strokeWidth="1.5" /></svg>
          <p className="lede">A thousand payments, one transaction. The agent signs a running total for each provider, and one transfer settles all of it.</p>
          <dl className="m"><dt>Good for</dt><dd>Fractions of a cent, many times a minute</dd><dt>Limits kept by</dt><dd>Rovix, up to the credits you hand over</dd><dt>Backing</dt><dd>One USDC held for every credit</dd></dl>
        </div>
      </section>
      <section className="sec ink split" aria-labelledby="who">
        <h2 id="who" className="d d2">Who can do what</h2>
        <div className="scroll" tabIndex={0}><table className="rows"><thead><tr><th scope="col">Action</th><th scope="col">You</th><th scope="col">Agent</th><th scope="col">Rovix</th></tr></thead><tbody>
          {[['Withdraw money', 'Yes', 'Never', 'Never'], ['Set or raise a limit', 'Yes', 'Never', 'Never'], ['Sign a payment', 'No need', 'Within limits', 'Never'], ['Submit a signed payment', 'Yes', 'Yes', 'Yes'], ['Pause an agent', 'Yes', 'Never', 'If the books do not match'], ['Pause every payment', 'Your account', 'Never', 'In an emergency'], ['Block a withdrawal', 'n/a', 'Never', 'Never']].map((r) => <tr key={r[0]}><th scope="row">{r[0]}</th><td>{r[1]}</td><td>{r[2]}</td><td>{r[3]}</td></tr>)}
        </tbody></table></div>
      </section>
      <section className="sec bluef on-blue end"><h2 className="d d2">Give an agent ten dollars</h2><div className="gate-go"><Link className="btn light" href="/app">Open an account</Link></div></section>
    </>
  );
}
