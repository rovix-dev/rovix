import type { Metadata } from 'next';
import Link from 'next/link';
import { Code } from '@/components/code';
import { MODELS_ON } from '@/content/live';
import { SITE, packed } from '@/content/site';

export const metadata: Metadata = { title: 'Developers', description: 'One key for open AI models, an SDK for payments, and three lines to charge agents.' };

export default function Developers() {
  return (
    <>
      <header className="page-top"><h1 className="d d1">Two lines to spend, three to sell</h1><p className="lede">Let your agent pay, or charge agents for your API.</p></header>
      <section className="sec paper split" aria-labelledby="models">
        <div className="prose"><h2 id="models" className="d d2">One key, over 100 models</h2><p className="lede" style={{ marginTop: 20 }}>Change the address and key in any tool made for OpenAI. <code>rovix/auto</code> picks the cheapest open model that fits.{!MODELS_ON && ' Opening soon.'}</p><p style={{ marginTop: 18 }}><Link className="link" href="/docs/models">Models guide</Link></p></div>
        <Code label="With OpenAI’s own library">{`import OpenAI from 'openai'

const ai = new OpenAI({
  baseURL: '${SITE}/v1',
  apiKey: process.env.ROVIX_AI_KEY, // rvx_ai_...
})

await ai.chat.completions.create({
  model: 'rovix/auto',
  messages: [{ role: 'user', content: 'Hello' }],
})`}</Code>
      </section>
      <section className="sec split" aria-labelledby="buy">
        <div className="prose"><h2 id="buy" className="d d2">Let an agent buy</h2><p className="lede" style={{ marginTop: 20 }}>Swap <code>fetch</code> for <code>agent.fetch</code>. It pays when a service asks, up to your limit.</p><p style={{ marginTop: 18 }}><Link className="link" href="/docs/sdk">SDK guide</Link></p></div>
        <div><Code label="Install">{`npm install ${SITE}${packed('sdk')}`}</Code><Code label="Agent code">{`import { connect } from '@rovix/sdk/node'

const agent = await connect() // gives you a link to approve, once

const res = await agent.fetch('https://api.example.com/search?q=base', {}, {
  maxTotal: 50_000n, // USDC has six decimals, so this is $0.05
})`}</Code></div>
      </section>
      <section className="sec paper split" aria-labelledby="sell">
        <div className="prose"><h2 id="sell" className="d d2">Charge agents</h2><p className="lede" style={{ marginTop: 20 }}>Wrap your API or MCP tool and set a price in dollars. Take USDC, or stocks if you want them.</p><p style={{ marginTop: 18 }}><Link className="link" href="/docs/providers">Provider guide</Link></p></div>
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
        <div className="prose"><h2 id="mcp" className="d d2">Or skip the code</h2><p className="lede" style={{ marginTop: 20 }}>Paste this into any MCP app. It gives you a link to approve, and that is all.</p><p style={{ marginTop: 18 }}><Link className="link" href="/docs/mcp">MCP guide</Link></p></div>
        <Code label="MCP settings">{`{
  "mcpServers": {
    "rovix": {
      "command": "npx",
      "args": ["-y", "${SITE}${packed('mcp')}"]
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
