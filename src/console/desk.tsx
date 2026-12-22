'use client';
import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import type { Address } from 'viem';
import { kept, type Fresh } from './connect-agent';
import Link from 'next/link';
import { call, useAction, useRovix, type Agent } from './state';
import { PaymentTable } from './payments';
import { formatCents } from '@/lib/money';
import { Empty, Gauge, Tag, usd, useAsked } from './ui';

/** Makes keys, so it brings the signing code with it. Fetched just after the page appears. */
const newAgent = () => import('./new-agent'), NewAgent = lazy(() => newAgent().then((m) => ({ default: m.NewAgent }))), ConnectAgent = lazy(() => import('./connect-agent').then((m) => ({ default: m.ConnectAgent })));
export const warmDesk = newAgent;

const n = (v: string) => Number(v), cents = formatCents;
/** Where you stand and what to do next. */
export function Overview() {
  const { data } = useRovix(), t = data!.totals, agents = data!.agents.filter((a) => a.status !== 'disabled'), total = n(t.inAccount), credits = BigInt(t.creditsFree) + BigInt(t.creditsWithAgents);
  const steps: [string, string, string, boolean][] = [
    ['Open your account', 'Done.', '', true], ['Add USDC', 'Send it from your wallet.', '/app/money?do=add', n(t.funded) > 0], ['Add an agent', 'Give it money and limits.', '/app/agents?do=add', data!.agents.length > 0], ['Let it pay', 'Paste its setup where your agent runs.', '/docs/getting-started#agent', n(t.volume) > 0],
  ], now = steps.findIndex((s) => !s[3]);
  return (
    <>
      <section className="master" aria-label="All your money">
        <div className="master-top"><h1 className="d d2">{cents(t.inAccount)}</h1><p className="lede">in your account{credits > 0n && <>, plus {cents(credits)} in credits</>}</p></div>
        {total > 0 && <div className="strip" role="img" aria-label={`${cents(t.free)} free, ${cents(BigInt(t.withAgents) + BigInt(t.reserved))} with agents`}>
          {n(t.free) > 0 && <div className="free" style={{ flexGrow: n(t.free) }} />}{agents.filter((a) => n(a.available) > 0).map((a) => <div key={a.id} className="share" style={{ flexGrow: n(a.available) }} />)}{n(t.reserved) > 0 && <div className="held" style={{ flexGrow: n(t.reserved) }} />}
        </div>}
        <dl className="reads"><div><dt>Free</dt><dd>{cents(t.free)}</dd></div><div><dt>With agents</dt><dd>{cents(BigInt(t.withAgents) + BigInt(t.reserved))}</dd></div><div><dt>Spent so far</dt><dd>{cents(t.spent)}</dd></div></dl>
        <div className="row quick"><Link className="btn blue" href="/app/money?do=add">Add USDC</Link><Link className="btn quiet" href="/app/agents?do=add">Add an agent</Link></div>
      </section>
      {now > 0 && <section className="block" aria-labelledby="next"><h2 id="next" className="d d3">Next: {steps[now][0].replace(/^[A-Z]/, (c: string) => c.toLowerCase())}</h2><ol className="todo">{steps.map(([name, what, href, done], i) => <li key={name} className={done ? 'done' : i === now ? 'now' : ''} aria-current={i === now ? 'step' : undefined}><b>{name}</b><p>{done ? 'Done' : what}</p>{i === now && <Link className="btn small blue" href={href}>{i === 3 ? 'See how' : name}</Link>}</li>)}</ol></section>}
      {n(t.volume) > 0 && <section className="block" aria-labelledby="recent"><div className="head"><h2 id="recent" className="d d3">Latest payments</h2><Link className="link" href="/app/payments">See all</Link></div><PaymentTable limit={4} /></section>}
    </>
  );
}

export function Agents() {
  const { data } = useRovix(), [adding, setAdding] = useAsked('add'), agents = data!.agents.filter((a) => a.status !== 'disabled'), closed = data!.agents.length - agents.length;
  const [asked, setAsked] = useState<{ address: Address; name: string } | null>(null), [back, setBack] = useState<{ a: Agent; fresh: Fresh } | null>(null), here = useRef(data!.agents);
  useEffect(() => {
    // An agent's own link: /app/agents?connect=0x...&name=...
    const q = new URLSearchParams(location.search), address = q.get('connect');
    if (address) { history.replaceState(null, '', location.pathname); if (/^0x[0-9a-fA-F]{40}$/.test(address) && !here.current.some((x) => x.signer.toLowerCase() === address.toLowerCase())) setAsked({ address: address as Address, name: (q.get('name') ?? '').slice(0, 40) }); return; }
    // The page was dropped while its owner was confirming in their wallet. Pick up where it stopped.
    const f = kept(), a = f && here.current.find((x) => x.signer.toLowerCase() === f.signer.toLowerCase());
    if (f && a) void newAgent().then((m) => m.settle(f)).then((named) => setBack({ a: named, fresh: f })).catch(() => {});
  }, []);
  const most = Math.max(...agents.map((a) => n(a.available) + n(a.credits)), 1);
  return (
    <>
      <div className="head"><h1 className="d d2">Agents</h1>{agents.length > 0 && <button type="button" className="btn blue" onClick={() => setAdding(true)}>Add an agent</button>}</div>
      {agents.length === 0 ? <Empty title="Add your first agent"><p>Give it a name, money and limits.</p><button type="button" className="btn blue" onClick={() => setAdding(true)}>Add an agent</button></Empty> : <ul className="desk">{agents.map((a) => <Channel key={a.id} a={a} most={most} />)}</ul>}
      {closed > 0 && <p className="hint" style={{ marginTop: 18 }}>{closed} closed {closed === 1 ? 'agent is' : 'agents are'} not shown. Their payments are still under <Link href="/app/payments">Payments</Link>.</p>}
      {(adding || asked) && <Suspense fallback={null}><NewAgent asked={asked} onClose={() => { setAdding(false); setAsked(null); }} /></Suspense>}
      {back && !adding && <Suspense fallback={null}><ConnectAgent a={back.a} fresh={back.fresh} onClose={() => setBack(null)} /></Suspense>}
    </>
  );
}

function Channel({ a, most }: { a: Agent; most: number }) {
  const { refresh } = useRovix(), { busy, run } = useAction(), day = n(a.limits.daily), used = day ? n(a.spentToday) / day : 0, left = n(a.available) + n(a.credits), off = a.status !== 'active';
  const hold = () => run('Working', async () => { await call('PATCH', `/agents/${a.id}`, { held: a.status !== 'held' }); await refresh(); }, a.status === 'held' ? `${a.name} can spend again` : `${a.name} is paused`);
  return (
    <li className={`chan${off ? ' off' : ''}`}>
      <div className="chan-top"><h3 className="d"><Link href={`/app/agents/${a.id}`}>{a.name}</Link></h3><Tag s={a.status} /></div>
      <Gauge left={left} whole={most} used={used} off={off} />
      <dl><div><dt>Can spend</dt><dd className="big">{cents(BigInt(a.available) + BigInt(a.credits))}</dd></div><div><dt>Today</dt><dd>{cents(a.spentToday)} <span>of {usd(a.limits.daily)}</span></dd></div></dl>
      <div className="chan-act">{a.status === 'suspended' ? <Link className="btn small quiet" href={`/app/agents/${a.id}`}>Open</Link> : <><Link className="btn small quiet" href={`/app/agents/${a.id}`}>Open</Link><button type="button" className={a.status === 'held' ? 'btn small blue' : 'link'} onClick={hold} disabled={!!busy}>{a.status === 'held' ? 'Resume' : 'Pause'}</button></>}</div>
    </li>
  );
}
