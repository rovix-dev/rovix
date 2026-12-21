import Link from 'next/link';
import { Gate } from '@/components/gate';

const CHECKS: [string, boolean, boolean][] = [
  ['Is this one of the account\'s agents?', true, true], ['Did its own key sign this payment?', true, true], ['Is the agent active and the account open?', true, true], ['Is it within the limit for one payment?', true, true], ['Is there room in today\'s budget?', true, true],
  ['Is there room in the 30-day budget?', true, true], ['Is this payee approved?', true, true], ['Is this type of service allowed?', true, false], ['Is the money set aside, and not already held?', true, true], ['Has this exact payment been made before?', true, true],
];
const Yes = () => <i role="img" aria-label="Yes" />;

export default function Home() {
  // One thousand small payments, drawn as one thousand strokes.
  const strokes = Array.from({ length: 1000 }, (_, i) => `M${((i % 200) * 3 + 1).toFixed(0)} ${Math.floor(i / 200) * 26 + 2}v20`).join('');
  return (
    <>
      <Gate />

      <section className="sec ink checks" aria-labelledby="checks">
        <div>
          <h2 id="checks" className="d d2">Ten checks before a dollar moves</h2>
          <p className="lede">Rovix runs them in milliseconds. For account payments, the contract on Base runs its own set again before the money leaves, whatever our server decided.</p>
          <p><Link className="link" href="/docs/spending-controls">How the limits work</Link></p>
        </div>
        <table>
          <caption className="sr">The checks on every payment, and who runs them</caption>
          <thead className="m"><tr><th scope="col"><span className="sr">Order</span></th><th scope="col">Check</th><th scope="col" className="who">Rovix</th><th scope="col" className="who">Contract</th></tr></thead>
          <tbody>{CHECKS.map(([t, r, c], i) => <tr key={t}><td className="m">{i + 1}</td><th scope="row">{t}</th><td className="who">{r && <Yes />}</td><td className="who">{c ? <Yes /> : <i className="none" role="img" aria-label="No" />}</td></tr>)}</tbody>
        </table>
      </section>

      <section className="two paper" aria-label="Two ways to pay">
        <div>
          <h2 className="d d2">Pay from the account</h2>
          <svg viewBox="0 0 600 128" role="img" aria-label="One payment, one transaction"><path d="M0 64H372" stroke="currentColor" strokeWidth="20" /><circle cx="470" cy="64" r="58" fill="var(--blue)" /></svg>
          <p className="lede">One payment, one transaction. USDC goes straight from the account to the payee and settles in seconds.</p>
          <dl className="m"><dt>Good for</dt><dd>Larger or occasional purchases</dd><dt>Limits kept by</dt><dd>The contract and Rovix</dd><dt>Fee</dt><dd>1.5% at most</dd></dl>
        </div>
        <div className="bluef on-blue">
          <h2 className="d d2">Pay with credits</h2>
          <svg viewBox="0 0 600 128" role="img" aria-label="One thousand payments, one transaction"><path d={strokes} stroke="currentColor" strokeWidth="1.5" /></svg>
          <p className="lede">A thousand payments, one transaction. The agent signs a running total for each provider, and one transfer settles all of it.</p>
          <dl className="m"><dt>Good for</dt><dd>Fractions of a cent, many times a minute</dd><dt>Limits kept by</dt><dd>Rovix, up to the credits you hand over</dd><dt>Backing</dt><dd>One USDC held for every credit</dd></dl>
        </div>
      </section>

      <section className="sec code-sec" aria-labelledby="code">
        <div>
          <h2 id="code" className="d d2">Your agent already knows how to call an API</h2>
          <pre className="bigcode" tabIndex={0} aria-label="Code example"><code>{`import { Rovix } from '@rovix/sdk'\n\nconst agent = Rovix.fromEnv()\n\nconst res = await agent.`}<b>fetch</b>{`(url, {}, {\n  `}<b>maxTotal</b>{`: 50_000n   // $0.05 at most\n})`}</code></pre>
        </div>
        <ul className="notes">
          <li>When a service answers <span className="m">402 Payment Required</span>, <span className="m">fetch</span> pays and asks again with the receipt.</li>
          <li>The agent&rsquo;s key stays with the agent. Rovix never sees it.</li>
          <li>There is an MCP server too, for agents you would rather not write code for.</li>
          <li style={{ borderColor: 'var(--blue)' }}><Link className="link" href="/developers">See the developer tools</Link></li>
        </ul>
      </section>

      <section className="sec paper" aria-labelledby="funds">
        <h2 id="funds" className="d d2" style={{ maxWidth: '10em' }}>What you can fund it with</h2>
        <table className="funds">
          <thead className="sr"><tr><th scope="col">Asset</th><th scope="col">How it works</th><th scope="col">Status</th></tr></thead>
          <tbody>
            <tr><th scope="row">USDC</th><td><p className="lede">Send it to your account&rsquo;s address on Base. Take back anything you have not set aside for an agent, whenever you like.</p></td><td><span className="tag on">Working on Base Sepolia</span></td></tr>
            <tr><th scope="row">NVDAc</th><td><p className="lede">Coinbase&rsquo;s tokenized NVIDIA stock. Sell what you need for USDC, straight into the account.</p></td><td><span className="tag part">Built, needs Base mainnet</span></td></tr>
            <tr><th scope="row">ANTc</th><td><p className="lede">Coinbase&rsquo;s tokenized Anthropic stock. The same route, once we have confirmed where it trades.</p></td><td><span className="tag part">Built, needs a trading route</span></td></tr>
          </tbody>
        </table>
        <p style={{ marginTop: 26, maxWidth: '44em' }}>Coinbase offers its tokenized stocks only to eligible people outside the United States. Rovix is not affiliated with Coinbase, NVIDIA or Anthropic.</p>
      </section>

      <section className="sec bluef on-blue end" aria-labelledby="end">
        <h2 id="end" className="d d1">Give an agent ten dollars and see what it does</h2>
        <p className="lede">Test USDC is free on Base Sepolia. Opening an account takes one wallet signature.</p>
        <div className="gate-go"><Link className="btn light" href="/app">Open an account</Link><Link className="btn" href="/docs/status">See what works today</Link></div>
      </section>
    </>
  );
}
