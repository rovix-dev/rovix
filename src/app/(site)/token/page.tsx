import type { Metadata } from 'next';
import Link from 'next/link';
import { Code } from '@/components/code';
import { Transparency } from '@/components/transparency';
import { ROVIX, STANDARD, TIERS, aiFee } from '@/lib/token';

const percent = (bps: number) => `${(bps / 100).toFixed(2)}%`;

export const metadata: Metadata = { title: 'Token', description: '$ROVIX is live on Base. See its official address, how it lowers the fees on AI models and payments, and what happens to the fees Rovix collects.' };

export default function Token() {
  return (
    <>
      <header className="page-top"><h1 className="d d1">Run your agents for less</h1><p className="lede">The more $ROVIX you hold, the less you pay in fees on AI models and payments.</p>
        <div style={{ maxWidth: 620, minWidth: 0 }}><Code label="The address of $ROVIX on Base">{ROVIX.address}</Code>
          <p style={{ margin: '14px 0 18px' }}>This is the only $ROVIX. Anything at another address is not ours.</p>
          <p style={{ display: 'flex', flexWrap: 'wrap', gap: '10px 28px' }}><a className="link" href={`https://basescan.org/token/${ROVIX.address}`} target="_blank" rel="noreferrer">See it on BaseScan</a><a className="link" href={`https://www.clanker.world/clanker/${ROVIX.address}`} target="_blank" rel="noreferrer">See it on Clanker</a></p></div></header>
      <section className="sec paper split" aria-labelledby="tiers"><div><h2 id="tiers" className="d d2">Hold it, pay less</h2><p className="lede" style={{ marginTop: 18 }}>A lower fee on AI models, payments and stock settlement. Hold it in the wallet that owns your account. It starts a day after you first hold enough.</p></div>
        <div className="scroll" tabIndex={0}><table className="rows"><thead><tr><th scope="col">Tier</th><th scope="col">Holding needed</th><th scope="col" className="num">Payment fee</th><th scope="col" className="num">AI fee</th></tr></thead><tbody>{[['Standard', 'None', percent(STANDARD.bps), percent(STANDARD.aiBps)], ...TIERS.map((t) => [t.name, t.tokens.toLocaleString('en-US'), percent(t.bps), percent(aiFee(STANDARD.aiBps, t.bps))])].map((r) => <tr key={r[0]}><th scope="row">{r[0]}</th><td>{r[1]}</td><td className="num">{r[2]}</td><td className="num">{r[3]}</td></tr>)}</tbody></table></div>
      </section>
      <section className="sec split" aria-labelledby="facts"><h2 id="facts" className="d d2">The token itself</h2>
        <table className="rows"><tbody>{[['Name', 'Rovix, ROVIX'], ['Network', 'Base'], ['Supply', '1,000,000,000'], ['Tax', '2% when you buy, 2% when you sell'], ['Launched', '29 December 2026, on Clanker']].map(([k, v]) => <tr key={k}><th scope="row">{k}</th><td>{v}</td></tr>)}</tbody></table></section>
      <section className="sec paper split" aria-labelledby="stake"><h2 id="stake" className="d d2">Stake it, earn AI credits</h2><div className="prose"><p className="lede">Daily credits for AI models, paid for by fees Rovix has collected. No new tokens are ever made to pay for them.</p><p>Staking is planned and not built. A day with no fees is a day with no credits.</p></div></section>
      <section className="sec" aria-labelledby="split"><h2 id="split" className="d d2">Where the rest goes</h2>
        <p className="lede" style={{ marginTop: 18 }}>What is left after costs and credits is split by the contract.</p>
        <div className="bar100" role="img" aria-label="80 percent to buy and burn, 20 percent to liquidity"><div><span>Buy $ROVIX on the market and burn it</span><b>80%</b></div><div><span>Liquidity</span><b>20%</b></div></div>
        <p style={{ marginTop: 24, maxWidth: '42em' }}>The 20% goes to a $ROVIX and NVDAc pool that the protocol owns. Pools can lose value, and this one does not hold up any price. Until this is switched on, both shares wait in the contract.</p>
      </section>
      <section className="sec ink split" aria-labelledby="live"><div><h2 id="live" className="d d2">The real numbers</h2><p className="lede" style={{ marginTop: 18 }}>Live from the contracts and our records.</p></div><Transparency /></section>
      <section className="sec paper split" aria-labelledby="never"><h2 id="never" className="d d2">What it will never buy</h2><div className="prose"><p className="lede">A better record, a better standing or a higher place in the list.</p><p>Everything in Rovix also works with USDC alone. The price of $ROVIX can fall to nothing. Nothing here is an offer or investment advice.</p><p><Link className="link" href="/docs/status">What is built so far</Link></p></div></section>
    </>
  );
}
