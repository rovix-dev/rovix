'use client';
import Link from 'next/link';
import { useState } from 'react';
import { ValueLine, percent } from '@/components/value-line';
import { formatCents, formatUsd, parseUsd } from '@/lib/money';
import { PLANS, type Plan } from '@/lib/trading';
import { call, useAction, useLoad, useRovix } from './state';
import { Busy, Copy, Dialog, Empty, Field, Fold, Money, Skeleton, usd, when } from './ui';

interface Limits { perTrade: string; daily: string; slippageBps: number; monthlyLossBps: number }
interface Desk { id: string; agentId: string; name: string; plan: Plan; planName: string; market: string | null; start: string; cash: string; value: string; returnBps: number; frozen: boolean; stopped: boolean; public: boolean; tradedToday: string; limits: Limits }
interface FullDesk extends Desk { holdings: { market: string; units: string; cost: string; value: string | null }[]; fills: { id: string; market: string; side: string; units: string; usd: string; price: string; gain: string | null; at: string }[]; values: [string, string][] }
interface Trade { markets: { symbol: string; name: string; kind: string; price: string }[]; desks: Desk[] }
const units = (u: string) => (Number(u) / 1e8).toLocaleString(undefined, { maximumSignificantDigits: 6 }), price = (p: string) => formatUsd(BigInt(p) / 100n / 10_000n * 10_000n);
const planOf = (d: Desk) => (d.market ? `${d.planName}, ${d.market}` : d.planName), stateOf = (d: Desk): [string, string] => (d.frozen ? ['no', 'Frozen'] : d.stopped ? ['part', 'Not buying'] : ['on', 'Practicing']);

export function TradePage() {
  const { data, reload } = useLoad<Trade>('/trade'), [open, setOpen] = useState<'new' | 'test' | null>(null), { data: acct } = useRovix(), live = acct!.agents.filter((a) => a.status !== 'disabled');
  return <>
    <div className="head"><h1 className="d d2">Trade</h1></div>
    <p className="lede" style={{ marginTop: 12, maxWidth: '36em' }}>Practice with live prices and pretend money. Nothing here can touch your USDC.</p>
    {!data ? <Skeleton /> : !live.length ? <Empty title="Add an agent first"><p>Each practice desk belongs to one of your agents.</p><Link className="btn blue" href="/app/agents?do=add">Add an agent</Link></Empty> : <>
      <div className="row" style={{ margin: '26px 0' }}><button type="button" className="btn blue" onClick={() => setOpen('new')} disabled={data.desks.length >= live.length}>Start practicing</button><button type="button" className="btn quiet" onClick={() => setOpen('test')}>Test a plan on the past</button></div>
      {!!data.desks.length && <section className="block" aria-label="Desks"><table className="rows acts"><tbody>{data.desks.map((d) => <tr key={d.id}><th scope="row"><Link href={`/app/trade/${d.id}`}>{d.name}</Link></th><td>{formatCents(d.value)}, {percent(d.returnBps)}. {planOf(d)}.</td><td><span className={`tag ${stateOf(d)[0]}`}>{stateOf(d)[1]}</span></td></tr>)}</tbody></table></section>}
    </>}
    {open === 'new' && data && <NewDesk t={data} onClose={() => setOpen(null)} done={reload} />}
    {open === 'test' && data && <TestPlan t={data} onClose={() => setOpen(null)} />}
  </>;
}

/** What a plan trades and what it may do. The same form starts a desk and tests the past. */
function useSetup(t: Trade, first: Plan) {
  const [plan, setPlan] = useState<Plan>(first), [market, setMarket] = useState(t.markets[0]?.symbol ?? ''), [cash, setCash] = useState('10000'), [per, setPer] = useState('1000'), [day, setDay] = useState('2000'), [slip, setSlip] = useState('1'), [loss, setLoss] = useState('10');
  const n = { cash: parseUsd(cash), per: parseUsd(per), day: parseUsd(day), slip: Math.round(Number(slip) * 100), loss: Math.round(Number(loss) * 100) };
  const bad = !n.cash ? 'Enter how much to practice with.' : !n.per || !n.day || n.per > n.day ? 'One trade cannot be more than one day.' : !(n.slip >= 10 && n.slip <= 1000) ? 'Set the price limit between 0.1% and 10%.' : !(n.loss >= 100 && n.loss <= 10_000) ? 'Set the loss limit between 1% and 100%.' : '';
  const body = () => ({ plan, ...(plan === 'agent' ? {} : { market }), cash: n.cash!.toString(), limits: { perTrade: n.per!.toString(), daily: n.day!.toString(), slippageBps: n.slip, monthlyLossBps: n.loss } });
  const fields = <>
    <Field label="Plan" hint={PLANS[plan].what}>{(p) => <select {...p} value={plan} onChange={(e) => setPlan(e.target.value as Plan)}>{(Object.keys(PLANS) as Plan[]).filter((k) => first === 'agent' || k !== 'agent').map((k) => <option key={k} value={k}>{PLANS[k].name}</option>)}</select>}</Field>
    {plan !== 'agent' && <Field label="What it trades">{(p) => <select {...p} value={market} onChange={(e) => setMarket(e.target.value)}>{t.markets.map((m) => <option key={m.symbol} value={m.symbol}>{m.name}, {price(m.price)}</option>)}</select>}</Field>}
    <Money label="Pretend money" value={cash} set={setCash} />
    <Fold title="Change its limits"><Money label="One trade" value={per} set={setPer} /><Money label="One day" value={day} set={setDay} />
      <Field label="Furthest from the market price, %" hint="A trade at a worse price than this is refused.">{(p) => <input {...p} inputMode="decimal" value={slip} onChange={(e) => setSlip(e.target.value)} />}</Field>
      <Field label="Stop buying after losing this much in a month, %">{(p) => <input {...p} inputMode="decimal" value={loss} onChange={(e) => setLoss(e.target.value)} />}</Field></Fold>
  </>;
  return { fields, bad, body, cash: n.cash };
}

function NewDesk({ t, onClose, done }: { t: Trade; onClose(): void; done(): void }) {
  const { data } = useRovix(), { busy, error, run } = useAction(), free = data!.agents.filter((a) => a.status !== 'disabled' && !t.desks.some((d) => d.agentId === a.id)), [agent, setAgent] = useState(free[0]?.id ?? ''), s = useSetup(t, 'agent');
  return <Dialog title="Start practicing" onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run('Starting', () => call('POST', '/trade/desks', { agentId: agent, ...s.body() }), 'The desk is open')) { done(); onClose(); } }}>
    <Field label="Agent">{(p) => <select {...p} value={agent} onChange={(e) => setAgent(e.target.value)}>{free.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>}</Field>{s.fields}
    {(s.bad || error) && <p className="err" role="alert">{s.bad || error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !!s.bad || !agent}><Busy on={busy} busy="Starting">Start practicing</Busy></button></div></form></Dialog>;
}

function TestPlan({ t, onClose }: { t: Trade; onClose(): void }) {
  const { busy, error, run } = useAction(), s = useSetup(t, 'steady'), [r, setR] = useState<any>();
  if (r) return <Dialog title="What would have happened" onClose={onClose} wide>
    <ValueLine values={r.values} start={s.cash!.toString()} label="Value each day" />
    <table className="rows"><tbody><tr><th scope="row">Result</th><td className="num">{percent(r.returnBps)}</td></tr><tr><th scope="row">Buying once and holding</th><td className="num">{percent(r.holdBps)}</td></tr><tr><th scope="row">Worst fall on the way</th><td className="num">{percent(r.worstBps)}</td></tr><tr><th scope="row">Trades</th><td className="num">{r.trades}</td></tr></tbody></table>
    <p className="hint" style={{ marginTop: 16 }}>{r.days} days of real closing prices. The past says little about what comes next.</p><div className="row end-row"><button type="button" className="btn quiet" onClick={() => setR(undefined)}>Try another</button></div></Dialog>;
  return <Dialog title="Test a plan on the past" onClose={onClose}><form onSubmit={(e) => { e.preventDefault(); void run('Testing', async () => setR(await call('POST', '/trade/backtest', s.body()))); }}>{s.fields}
    {(s.bad || error) && <p className="err" role="alert">{s.bad || error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !!s.bad}><Busy on={busy} busy="Testing">Test it</Busy></button></div></form></Dialog>;
}

export function DeskPage({ id }: { id: string }) {
  const { data: d, error: gone, reload } = useLoad<FullDesk>(`/trade/desks/${id}`), { busy, error, run } = useAction(), [closing, setClosing] = useState(false), [link, setLink] = useState(false);
  if (gone && !d) return <Empty title="No desk here"><p>It may have been closed.</p><Link className="btn quiet" href="/app/trade">All desks</Link></Empty>;
  if (!d) return <Skeleton />;
  const change = (b: object, done: string) => run('Working', async () => { await call('PATCH', `/trade/desks/${id}`, b); reload(); }, done), [tone, word] = stateOf(d), l = d.limits;
  return <>
    <p><Link className="link" href="/app/trade">All desks</Link></p>
    <div className="head" style={{ marginTop: 20 }}><h1 className="d d2">{d.name}</h1></div><p className="lede">{planOf(d)}. Pretend money, live prices.</p><p className="row" style={{ marginTop: 12 }}><span className={`tag ${tone}`}>{word}</span></p>
    <dl className="reads"><div><dt>Worth</dt><dd>{formatCents(d.value)}</dd></div><div><dt>Since it started</dt><dd>{percent(d.returnBps)}</dd></div><div><dt>Cash</dt><dd>{formatCents(d.cash)}</dd></div></dl>
    <ValueLine values={d.values} start={d.start} label="Value each day" />
    {error && <p className="err" role="alert">{error}</p>}
    {!!d.holdings.length && <section className="block" aria-labelledby="holds"><h2 id="holds" className="d d3" style={{ marginBottom: 12 }}>Holding</h2><table className="rows"><tbody>{d.holdings.map((h) => <tr key={h.market}><th scope="row">{units(h.units)} {h.market}</th><td>Paid {formatCents(h.cost)}</td><td className="num">{h.value ? formatCents(h.value) : 'No price now'}</td></tr>)}</tbody></table></section>}
    <section className="block" aria-labelledby="man"><h2 id="man" className="d d3" style={{ marginBottom: 12 }}>Manage</h2><table className="rows acts"><tbody>
      <tr><th scope="row">Freeze</th><td>Stops every trade right away.</td><td><button type="button" className={`btn small ${d.frozen ? 'blue' : 'quiet'}`} disabled={!!busy} onClick={() => change({ frozen: !d.frozen }, d.frozen ? 'It can trade again' : 'Frozen')}>{d.frozen ? 'Let it trade' : 'Freeze'}</button></td></tr>
      <tr><th scope="row">Limits</th><td>{usd(l.perTrade)} a trade, {usd(l.daily)} a day. Stops buying after losing {l.monthlyLossBps / 100}% in a month.</td><td /></tr>
      <tr><th scope="row">Public page</th><td>{d.public ? 'Anyone with the link can see how it does.' : 'Only you can see it.'}</td><td><div className="row">{d.public && <button type="button" className="btn small quiet" onClick={() => setLink(true)}>Link</button>}<button type="button" className="btn small quiet" disabled={!!busy} onClick={() => change({ public: !d.public }, d.public ? 'Only you can see it now' : 'Its page is public')}>{d.public ? 'Make private' : 'Make public'}</button></div></td></tr>
      <tr><th scope="row">Close</th><td>Ends this desk, so you can start over.</td><td><button type="button" className="btn small quiet" onClick={() => setClosing(true)}>Close desk</button></td></tr>
    </tbody></table></section>
    <section className="block" aria-labelledby="fills"><h2 id="fills" className="d d3" style={{ marginBottom: 12 }}>Trades</h2>{!d.fills.length ? <p className="lede">{d.plan === 'agent' ? 'None yet. Ask your agent to trade, or call it from your code.' : 'None yet. It looks once a day.'} {d.plan === 'agent' && <Link className="link" href="/docs/trade">How to</Link>}</p>
      : <table className="rows hist"><thead className="sr"><tr><th>Trade</th><th>When</th><th>Amount</th></tr></thead><tbody>{d.fills.slice(0, 12).map((f) => <tr key={f.id}><th scope="row">{f.side === 'buy' ? 'Bought' : 'Sold'} {units(f.units)} {f.market}{f.gain !== null && <span className="hint"> ({f.gain[0] === '-' ? 'lost' : 'made'} {formatCents(f.gain.replace('-', ''))})</span>}</th><td>{when(f.at)}</td><td className="num">{formatCents(f.usd)}</td></tr>)}</tbody></table>}</section>
    {link && <Dialog title="Public page" onClose={() => setLink(false)}><p>It shows the agent&rsquo;s name, its trades and how it does. It never says whose it is.</p><div className="row" style={{ marginTop: 16 }}><code className="m addr">{`${location.origin}/analytics/trade/${id}`}</code><Copy text={`${location.origin}/analytics/trade/${id}`} label="Copy link" main /></div></Dialog>}
    {closing && <Dialog title="Close this desk?" onClose={() => setClosing(false)}><p>Its trades and public page go away for good. No real money is involved.</p><div className="row end-row"><button type="button" className="btn stop" disabled={!!busy} onClick={async () => { if (await run('Closing', () => call('PATCH', `/trade/desks/${id}`, { close: true }), 'The desk is closed')) window.location.assign('/app/trade'); }}><Busy on={busy} busy="Closing">Close desk</Busy></button></div></Dialog>}
  </>;
}
