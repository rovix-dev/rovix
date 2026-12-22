import type { Metadata } from 'next';
import Link from 'next/link';
import { Code } from '@/components/code';
import { SITE } from '@/content/site';

export const metadata: Metadata = { title: 'Developers', description: 'SDK, API and MCP server for giving agents a budget and charging agents for your service.' };

export default function Developers() {
  return (
    <>
      <header className="page-top"><h1 className="d d1">Two lines to spend, three to sell</h1><p className="lede">Let your agent pay, or charge agents for your API.</p></header>
      <section className="sec paper split" aria-labelledby="buy">
        <div className="prose"><h2 id="buy" className="d d2">Let an agent buy</h2><p className="lede" style={{ marginTop: 20 }}>Swap <code>fetch</code> for <code>agent.fetch</code>. It pays when a service asks, up to your limit.</p><p style={{ marginTop: 18 }}><Link className="link" href="/docs/sdk">SDK guide</Link></p></div>
        <div><Code label="Install">{`npm install ${SITE}/sdk/rovix-sdk.tgz`}</Code><Code label="Agent code">{`import { Rovix } from '@rovix/sdk'

const agent = Rovix.fromEnv()

const res = await agent.fetch('https://api.example.com/search?q=base', {}, {
  maxTotal: 50_000n, // USDC has six decimals, so this is $0.05
})`}</Code></div>
      </section>
      <section className="sec split" aria-labelledby="sell">
        <div className="prose"><h2 id="sell" className="d d2">Charge agents</h2><p className="lede" style={{ marginTop: 20 }}>Wrap your API. Rovix takes the payment.</p><p style={{ marginTop: 18 }}><Link className="link" href="/docs/providers">Provider guide</Link></p></div>
        <Code label="Provider code">{`import { RovixProvider } from '@rovix/sdk'

const rovix = new RovixProvider({
  apiKey: process.env.ROVIX_API_KEY!,
  serviceId: 'svc_...',
  apiUrl: '${SITE}',
})

export const GET = rovix.protect(async (req, receipt) => {
  return Response.json({ answer: 42, paidBy: receipt.account })
})`}</Code>
      </section>
      <section className="sec ink split" aria-labelledby="mcp">
        <div className="prose"><h2 id="mcp" className="d d2">Or skip the code</h2><p className="lede" style={{ marginTop: 20 }}>Connect any MCP client. It can pay, but it cannot change limits.</p><p style={{ marginTop: 18 }}><Link className="link" href="/docs/mcp">MCP guide</Link></p></div>
        <Code label="MCP settings">{`{
  "mcpServers": {
    "rovix": {
      "command": "npx",
      "args": ["-y", "${SITE}/sdk/rovix-mcp.tgz"],
      "env": {
        "ROVIX_ACCOUNT": "0x...",
        "ROVIX_AGENT_ID": "1",
        "ROVIX_AGENT_KEY": "0x...",
        "ROVIX_API_URL": "${SITE}"
      }
    }
  }
}`}</Code>
      </section>
      <section className="sec paper" aria-labelledby="more"><h2 id="more" className="d d2">Everything else</h2><div className="facts" style={{ marginTop: 40 }}>
        {[['API reference', 'Every endpoint and error.', '/docs/api'], ['Run it locally', 'One command, with test USDC.', '/docs/getting-started#local'], ['HTTP 402', 'How Rovix works with x402.', '/docs/http-402'], ['Source', 'All the code, in one place.', 'https://github.com/rovix-dev/rovix']].map(([t, b, h]) => <div key={t}><h3 className="d d3">{t}</h3><div><p className="lede">{b}</p><p><Link className="link" href={h}>Open {t}</Link></p></div></div>)}
      </div></section>
    </>
  );
}
