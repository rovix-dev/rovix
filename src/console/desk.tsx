'use client';
import Link from 'next/link';
import { useState } from 'react';
import { call, useAction, useRovix, type Agent } from './state';
import { NewAgent } from './new-agent';
import { formatCents } from '@/lib/money';
import { Empty, Gauge, Tag, usd } from './ui';

const n = (v: string) => Number(v), cents = formatCents;
export function Desk() {
  const { data } = useRovix(), [adding, setAdding] = useState(false), t = data!.totals, agents = data!.agents.filter((a) => a.status !== 'disabled'), closed = data!.agents.length - agents.length;
  const total = n(t.inAccount), most = Math.max(...agents.map((a) => n(a.available) + n(a.credits)), 1);
  return (
    <>
      <section className="master" aria-label="All your money">
        <div className="master-top"><h1 className="d d2">{cents(t.inAccount)}</h1><p className="lede">in your account{n(t.creditsFree) + n(t.creditsWithAgents) > 0 && <>, plus {cents(BigInt(t.creditsFree) + BigInt(t.creditsWithAgents))} in credits</>}</p></div>
        {total > 0 && <div className="strip" role="img" aria-label={`${cents(t.free)} free, ${cents(t.withAgents)} with agents, ${cents(t.reserved)} held`}>
          {n(t.free) > 0 && <div className="free" style={{ flexGrow: n(t.free) }} />}{agents.filter((a) => n(a.available) > 0).map((a) => <div key={a.id} className="share" style={{ flexGrow: n(a.available) }} />)}{n(t.reserved) > 0 && <div className="held" style={{ flexGrow: n(t.reserved) }} />}
        </div>}
        <dl className="reads"><div><dt>Free</dt><dd>{cents(t.free)}</dd></div><div><dt>With agents</dt><dd>{cents(t.withAgents)}</dd></div><div><dt>Held for payments</dt><dd>{cents(t.reserved)}</dd></div><div><dt>Spent so far</dt><dd>{cents(t.spent)}</dd></div><div><dt>Of that, fees</dt><dd>{cents(t.fees)}</dd></div></dl>
      </section>
      {agents.length === 0 ? <Empty title={total === 0 ? 'Add some USDC, then an agent' : 'Add your first agent'}><p>{total === 0 ? 'An agent can only spend money you set aside for it.' : 'Give it a name, some limits and a share of your money.'}</p><div className="row">{total === 0 && <Link className="btn blue" href="/app/money">Add USDC</Link>}<button type="button" className={`btn ${total === 0 ? 'quiet' : 'blue'}`} onClick={() => setAdding(true)}>Add an agent</button></div></Empty>
        : <section aria-labelledby="agents"><div className="head"><h2 id="agents" className="d d3">Agents</h2><button type="button" className="btn blue small" onClick={() => setAdding(true)}>Add an agent</button></div><ul className="desk">{agents.map((a) => <Channel key={a.id} a={a} most={most} />)}</ul></section>}
      {closed > 0 && <p className="hint" style={{ marginTop: 18 }}>{closed} closed {closed === 1 ? 'agent is' : 'agents are'} not shown. Their payments are still under <Link href="/app/payments">Payments</Link>.</p>}
      {adding && <NewAgent onClose={() => setAdding(false)} onDone={() => setAdding(false)} />}
    </>
  );
}

function Channel({ a, most }: { a: Agent; most: number }) {
  const { refresh } = useRovix(), { busy, run } = useAction(), day = n(a.limits.daily), used = day ? n(a.spentToday) / day : 0, left = n(a.available) + n(a.credits), off = a.status !== 'active';
  const hold = () => run('Working', async () => { await call('PATCH', `/agents/${a.id}`, { held: a.status !== 'held' }); await refresh(); }, a.status === 'held' ? `${a.name} can spend again` : `${a.name} is on hold`);
  return (
    <li className={`chan${off ? ' off' : ''}`}>
      <div className="chan-top"><h3 className="d"><Link href={`/app/agents/${a.id}`}>{a.name}</Link></h3><Tag s={a.status} /></div>
      <Gauge left={left} whole={most} used={used} off={off} />
      <dl><div><dt>Can spend</dt><dd className="big">{cents(BigInt(a.available) + BigInt(a.credits))}</dd></div><div><dt>Today</dt><dd>{cents(a.spentToday)} <span>of {usd(a.limits.daily)}</span></dd></div><div><dt>One payment</dt><dd>{usd(a.limits.perPayment)}</dd></div></dl>
      <div className="chan-act">{a.status === 'suspended' ? <Link className="btn small quiet" href={`/app/agents/${a.id}`}>Open</Link> : <><Link className="btn small" href={`/app/agents/${a.id}`}>Open</Link><button type="button" className={`btn small ${a.status === 'held' ? 'blue' : 'quiet'}`} onClick={hold} disabled={!!busy}>{a.status === 'held' ? 'Lift hold' : 'Hold'}</button></>}</div>
    </li>
  );
}
