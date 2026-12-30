'use client';
import { Suspense, lazy, useEffect, useState } from 'react';
import type { Address } from 'viem';
import { LinkAgent } from './apps';
import { kept, midway, same, type Fresh } from './connect-agent';
import { at, stockUsd, useStockState, useStocks } from './use-stocks';
import Link from 'next/link';
import { call, useAction, useRovix, type Agent } from './state';
import { PaymentTable } from './payments';
import { formatCents } from '@/lib/money';
import { Empty, Gauge, Tag, stateOf, usd, useAsked } from './ui';

/** Makes keys, so it brings the signing code with it. Fetched just after the page appears. */
const newAgent = () => import('./new-agent'), NewAgent = lazy(() => newAgent().then((m) => ({ default: m.NewAgent }))), ConnectAgent = lazy(() => import('./connect-agent').then((m) => ({ default: m.ConnectAgent }))), GiveMoney = lazy(() => import('./funds').then((m) => ({ default: m.GiveMoney }))), StockBudget = lazy(() => import('./stocks').then((m) => ({ default: m.StockBudget })));
export const warmDesk = newAgent;

const n = (v: string) => Number(v), cents = formatCents;
/** Where you stand and what to do next. */
export function Overview() {
  const { data, health } = useRovix(), { s, loading } = useStockState(), offered = !!health.stocks && (loading || !!s), held = s?.holdings.reduce((x, h) => x + (at(BigInt(h.units), h.price) ?? 0n), 0n) ?? 0n, t = data!.totals, agents = data!.agents.filter((a) => a.status !== 'disabled'), total = n(t.inAccount), credits = BigInt(t.creditsFree) + BigInt(t.creditsWithAgents);
  const steps: [string, string, string, boolean][] = [
    ['Open your account', 'Done.', '', true], offered ? ['Add a stock or USDC', 'Send it from your wallet.', '/app/money', n(t.funded) > 0 || !!s?.holdings.length || n(t.volume) > 0] : ['Add USDC', 'Send it from your wallet.', '/app/money?do=add', n(t.funded) > 0], agents.length && !agents.some((a) => a.allocated !== '0') && !s?.budgets.length && t.volume === '0' ? ['Give your agent money', 'It has none yet.', '/app/agents', false] : ['Add an agent', 'Give it money and limits.', '/app/agents?do=add', data!.agents.length > 0], ['Let it pay', 'Ask it to buy something.', agents.find((a) => a.hosted) ? `/app/agents/${agents.find((a) => a.hosted)!.id}?do=link` : '/docs/getting-started#agent', n(t.volume) > 0],
  ], now = steps.findIndex((s) => !s[3]);
  return (
    <>
      <section className="master" aria-label="All your money">
        <div className="master-top"><h1 className="d d2">{cents(t.inAccount)}</h1><p className="lede">in {held > 0n ? 'USDC' : 'your account'}{held > 0n && <>, plus {cents(held)} in stocks</>}{credits > 0n && <>, plus {cents(credits)} in credits</>}</p></div>
        {total > 0 && <div className="strip" role="img" aria-label={`${cents(t.free)} free, ${cents(BigInt(t.withAgents) + BigInt(t.reserved))} with agents`}>
          {n(t.free) > 0 && <div className="free" style={{ flexGrow: n(t.free) }} />}{agents.filter((a) => n(a.available) > 0).map((a) => <div key={a.id} className="share" style={{ flexGrow: n(a.available) }} />)}{n(t.reserved) > 0 && <div className="held" style={{ flexGrow: n(t.reserved) }} />}
        </div>}
        <dl className="reads"><div><dt>Free</dt><dd>{cents(t.free)}</dd></div><div><dt>With agents</dt><dd>{cents(BigInt(t.withAgents) + BigInt(t.reserved))}</dd></div><div><dt>Spent so far</dt><dd>{cents(t.spent)}</dd></div></dl>
        <div className="row quick">{offered && <Link className="btn blue" href="/app/money?do=stock">Add a stock</Link>}<Link className={`btn ${offered ? 'quiet' : 'blue'}`} href="/app/money?do=add">Add USDC</Link>{!offered && <Link className="btn quiet" href="/app/agents?do=add">Add an agent</Link>}</div>
      </section>
      {now > 0 && <section className="block" aria-labelledby="next"><h2 id="next" className="d d3">Next: {steps[now][0].replace(/^[A-Z]/, (c: string) => c.toLowerCase())}</h2><ol className="todo">{steps.map(([name, what, href, done], i) => <li key={name} className={done ? 'done' : i === now ? 'now' : ''} aria-current={i === now ? 'step' : undefined}><b>{name}</b><p>{done ? 'Done' : what}</p>{i === now && <Link className="btn small blue" href={href}>{i === 3 ? 'See how' : name}</Link>}</li>)}</ol></section>}
      {n(t.volume) > 0 && <section className="block" aria-labelledby="recent"><div className="head"><h2 id="recent" className="d d3">Latest payments</h2><Link className="link" href="/app/payments">See all</Link></div><PaymentTable limit={4} /></section>}
    </>
  );
}

export function Agents() {
  const { data, refresh } = useRovix(), stocks = useStocks(), [adding, setAdding] = useAsked('add'), all = data!.agents, agents = all.filter((a) => a.status !== 'disabled'), closed = all.length - agents.length;
  const [asked, setAsked] = useState<{ address: Address; name: string } | null>(null), [setup, setSetup] = useState<{ a: Agent; fresh: Fresh } | null>(null), [give, setGive] = useState<Agent | null>(null), [linked, setLinked] = useState<Agent | null>(null);
  useEffect(() => {
    // An agent's own link: /app/agents?connect=0x...&name=...
    const q = new URLSearchParams(location.search), address = q.get('connect'); if (!address) return;
    history.replaceState(null, '', location.pathname);
    if (/^0x[0-9a-fA-F]{40}$/.test(address) && !all.some((x) => same(x.signer, address))) setAsked({ address: address as Address, name: (q.get('name') ?? '').slice(0, 40) });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // A new agent has arrived. Show its setup, whatever became of the form or the page it was made on.
  useEffect(() => {
    if (setup) return;
    for (const fresh of kept()) {
      if (midway.has(fresh.signer.toLowerCase())) continue;
      const a = !fresh.closed && all.find((x) => same(x.signer, fresh.signer)); if (!a) continue;
      setSetup({ a, fresh }); setAdding(false);
      void newAgent().then((m) => m.settle(fresh)).then(() => refresh()).catch(() => {}); return;
    }
  }, [all, setup, refresh, setAdding]);
  const waiting = kept(), setupOf = (a: Agent) => waiting.find((f) => same(f.signer, a.signer));
  const most = Math.max(...agents.map((a) => n(a.available) + n(a.credits) + Number(stockUsd(stocks, a))), 1);
  return (
    <>
      <div className="head"><h1 className="d d2">Agents</h1>{agents.length > 0 && <button type="button" className="btn blue" onClick={() => setAdding(true)}>Add an agent</button>}</div>
      {agents.length === 0 ? <Empty title="Add your first agent"><p>Give it a name, money and limits.</p><button type="button" className="btn blue" onClick={() => setAdding(true)}>Add an agent</button></Empty> : <ul className="desk">{agents.map((a) => <Channel key={a.id} a={a} stock={stockUsd(stocks, a)} most={most} onGive={() => setGive(a)} onSetup={setupOf(a) && (() => setSetup({ a, fresh: setupOf(a)! }))} />)}</ul>}
      {closed > 0 && <p className="hint" style={{ marginTop: 18 }}>{closed} closed {closed === 1 ? 'agent is' : 'agents are'} not shown. Their payments are still under <Link href="/app/payments">Payments</Link>.</p>}
      {(adding || asked) && !setup && <Suspense fallback={null}><NewAgent asked={asked} onMade={setLinked} onClose={() => { setAdding(false); setAsked(null); }} /></Suspense>}
      {linked && <LinkAgent a={all.find((x) => x.id === linked.id) ?? linked} onClose={() => setLinked(null)} />}
      {setup && <Suspense fallback={null}><ConnectAgent a={setup.a} fresh={setup.fresh} onClose={() => setSetup(null)} onGive={() => setGive(setup.a)} /></Suspense>}
      {give && !setup && <Suspense fallback={null}>{data!.totals.free === '0' && stocks?.holdings.length ? <StockBudget a={give} onClose={() => setGive(null)} /> : <GiveMoney a={all.find((x) => x.id === give.id) ?? give} onClose={() => setGive(null)} />}</Suspense>}
    </>
  );
}

function Channel({ a, stock, most, onGive, onSetup }: { a: Agent; stock: bigint; most: number; onGive(): void; onSetup?(): void }) {
  const { refresh } = useRovix(), { busy, run } = useAction(), day = n(a.limits.daily), used = day ? n(a.spentToday) / day : 0, left = n(a.available) + n(a.credits) + Number(stock), off = a.status !== 'active', state = stock > 0n && stateOf(a) === 'empty' ? 'active' : stateOf(a);
  const hold = () => run('Working', async () => { await call('PATCH', `/agents/${a.id}`, { held: a.status !== 'held' }); await refresh(); }, a.status === 'held' ? `${a.name} can spend again` : `${a.name} is paused`);
  return (
    <li className={`chan${off ? ' off' : ''}`}>
      <div className="chan-top"><h3 className="d"><Link href={`/app/agents/${a.id}`}>{a.name}</Link></h3><Tag s={state} /></div>
      <Gauge left={left} whole={most} used={used} off={off} />
      <dl><div><dt>Can spend</dt><dd className="big">{cents(BigInt(a.available) + BigInt(a.credits) + stock)}</dd></div>{state !== 'empty' && <div><dt>Today</dt><dd>{cents(a.spentToday)} <span>of {usd(a.limits.daily)}</span></dd></div>}</dl>
      <div className="chan-act">
        {!off && (onSetup || state === 'empty') && <button type="button" className="btn small blue" onClick={onSetup ?? onGive}>{onSetup ? 'Get its setup' : 'Give it money'}</button>}
        <Link className="btn small quiet" href={`/app/agents/${a.id}`}>Open</Link>
        {(state === 'active' && !onSetup || state === 'held') && <button type="button" className={off ? 'btn small blue' : 'link'} onClick={hold} disabled={!!busy}>{off ? 'Resume' : 'Pause'}</button>}
      </div>
    </li>
  );
}
