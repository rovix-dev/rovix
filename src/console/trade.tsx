'use client';
import Link from 'next/link';
import { useState } from 'react';
import { parseAbi, type Address } from 'viem';
import { RovixDeskAbi, RovixTradeAbi } from '@contracts/abi';
import { ValueLine, percent } from '@/components/value-line';
import { formatCents, formatUsd, parseUsd } from '@/lib/money';
import { PLANS, type Plan } from '@/lib/trading';
import { call, useAction, useLoad, useRovix } from './state';
import { chainReader } from './signing';
import { useWalletUsdc } from './funds';
import { Addr, Busy, Copy, Dialog, Empty, Field, Fold, Money, Skeleton, usd, when } from './ui';

interface Limits { perTrade: string; daily: string; slippageBps: number; monthlyLossBps: number }
interface Desk { id: string; practice: boolean; agentId: string; name: string; plan: Plan; planName: string; market: string | null; start: string; cash: string; value: string; made: string; returnBps: number; frozen: boolean; stopped: boolean; public: boolean; tradedToday: string; limits: Limits; address?: Address; frozenOnBase?: boolean; wrongKey?: boolean; signer?: Address }
interface Holding { market: string; token?: Address; raw?: string; units: string; cost: string | null; value: string | null; least?: string }
interface FullDesk extends Desk { holdings: Holding[]; fills: { id: string; market: string; side: string; units: string; usd: string; price: string; gain: string | null; txHash: string | null; at: string }[]; values: [string, string][] }
interface Trade { markets: { symbol: string; name: string; kind: string; price: string }[]; real: { contract: Address; most: string | null } | null; desks: Desk[] }
const units = (u: string) => (Number(u) / 1e8).toLocaleString(undefined, { maximumSignificantDigits: 6 }), price = (p: string) => formatUsd(BigInt(p) / 100n / 10_000n * 10_000n), plain = (v: string | bigint) => formatUsd(BigInt(v), { symbol: false }).replace(/,/g, '').replace(/\.00$/, '');
const planOf = (d: Desk) => (d.market ? `${d.planName}, ${d.market}` : d.planName), stateOf = (d: Desk): [string, string] => (d.frozen ? ['no', 'Frozen'] : d.stopped ? ['part', 'Not buying'] : ['on', d.practice ? 'Practicing' : 'Trading']);
const erc20 = parseAbi(['function approve(address,uint256) returns (bool)', 'function allowance(address,address) view returns (uint256)']);

/** Lets a contract take exactly this much from the wallet, unless it already may. */
function useAllow() {
  const { tx, health, data } = useRovix(), usdc = health.contracts.usdc as Address, owner = data!.account.owner;
  return async (spender: Address, n: bigint, step: (s: string) => void, then: string) => {
    const has = await chainReader().readContract({ address: usdc, abi: erc20, functionName: 'allowance', args: [owner, spender] }).catch(() => 0n);
    if (has < n) { step('Confirm 1 of 2: allow it'); await tx({ address: usdc, abi: erc20, functionName: 'approve', args: [spender, n] }); step(`Confirm 2 of 2: ${then}`); } else step('Confirm in your wallet');
  };
}

export function TradePage() {
  const { data, reload } = useLoad<Trade>('/trade'), [open, setOpen] = useState<'new' | 'test' | null>(null), { data: acct } = useRovix(), live = acct!.agents.filter((a) => a.status !== 'disabled');
  return <>
    <div className="head"><h1 className="d d2">Trade</h1></div>
    <p className="lede" style={{ marginTop: 12, maxWidth: '36em' }}>{data?.real ? 'Let an agent trade inside limits it cannot break. Practice first, or use real money.' : 'Practice with live prices and pretend money. Nothing here can touch your USDC.'}</p>
    {!data ? <Skeleton /> : !live.length ? <Empty title="Add an agent first"><p>Each desk belongs to one of your agents.</p><Link className="btn blue" href="/app/agents?do=add">Add an agent</Link></Empty> : <>
      <div className="row" style={{ margin: '26px 0' }}><button type="button" className="btn blue" onClick={() => setOpen('new')} disabled={data.desks.length >= live.length}>Open a desk</button><button type="button" className="btn quiet" onClick={() => setOpen('test')}>Test a plan on the past</button></div>
      {!!data.desks.length && <section className="block" aria-label="Desks"><table className="rows acts"><tbody>{data.desks.map((d) => <tr key={d.id}><th scope="row"><Link href={`/app/trade/${d.id}`}>{d.name}</Link></th><td>{formatCents(d.value)} {d.practice ? 'pretend' : 'real'}, {percent(d.returnBps)}. {planOf(d)}.</td><td><span className={`tag ${stateOf(d)[0]}`}>{stateOf(d)[1]}</span></td></tr>)}</tbody></table></section>}
    </>}
    {open === 'new' && data && <NewDesk t={data} onClose={() => setOpen(null)} done={reload} />}
    {open === 'test' && data && <TestPlan t={data} onClose={() => setOpen(null)} />}
  </>;
}

/** The four numbers a desk keeps to. */
function useLimits(first: Limits) {
  const [per, setPer] = useState(plain(first.perTrade)), [day, setDay] = useState(plain(first.daily)), [slip, setSlip] = useState(String(first.slippageBps / 100)), [loss, setLoss] = useState(String(first.monthlyLossBps / 100));
  const n = { per: parseUsd(per), day: parseUsd(day), slip: Math.round(Number(slip) * 100), loss: Math.round(Number(loss) * 100) };
  const bad = !n.per || !n.day || n.per > n.day ? 'One trade cannot be more than one day.' : n.per < 1_000_000n ? 'The smallest trade is $1.' : !(n.slip >= 10 && n.slip <= 1000) ? 'Set the price limit between 0.1% and 10%.' : !(n.loss >= 100 && n.loss <= 10_000) ? 'Set the loss limit between 1% and 100%.' : '';
  return { bad, set: (l: { per: string; day: string }) => { setPer(l.per); setDay(l.day); }, value: () => ({ perTrade: n.per!, daily: n.day!, slippageBps: n.slip, monthlyLossBps: n.loss }), text: () => ({ perTrade: n.per!.toString(), daily: n.day!.toString(), slippageBps: n.slip, monthlyLossBps: n.loss }),
    fields: <><Money label="One trade" value={per} set={setPer} /><Money label="One day" value={day} set={setDay} />
      <Field label="Furthest from the market price, %" hint="A trade at a worse price than this is refused.">{(p) => <input {...p} inputMode="decimal" value={slip} onChange={(e) => setSlip(e.target.value)} />}</Field>
      <Field label="Stop buying after losing this much in a month, %">{(p) => <input {...p} inputMode="decimal" value={loss} onChange={(e) => setLoss(e.target.value)} />}</Field></> };
}
const PRACTICE: Limits = { perTrade: '1000000000', daily: '2000000000', slippageBps: 100, monthlyLossBps: 1000 };

/** What a desk trades by itself, if anything. */
function PlanFields({ t, plan, setPlan, market, setMarket, all }: { t: Trade; plan: Plan; setPlan(p: Plan): void; market: string; setMarket(m: string): void; all: boolean }) {
  return <><Field label="Plan" hint={PLANS[plan].what}>{(p) => <select {...p} value={plan} onChange={(e) => setPlan(e.target.value as Plan)}>{(Object.keys(PLANS) as Plan[]).filter((k) => all || k !== 'agent').map((k) => <option key={k} value={k}>{PLANS[k].name}</option>)}</select>}</Field>
    {plan !== 'agent' && <Field label="What it trades">{(p) => <select {...p} value={market} onChange={(e) => setMarket(e.target.value)}>{t.markets.map((m) => <option key={m.symbol} value={m.symbol}>{m.name}, {price(m.price)}</option>)}</select>}</Field>}</>;
}

function NewDesk({ t, onClose, done }: { t: Trade; onClose(): void; done(): void }) {
  const { data, tx } = useRovix(), { busy, error, run } = useAction(), allow = useAllow(), wallet = useWalletUsdc(), [real, setReal] = useState(false), [step, setStep] = useState('Starting');
  // An agent that is practicing can move on to real money. One with real money already has its desk.
  const free = data!.agents.filter((a) => a.status !== 'disabled' && !t.desks.some((d) => d.agentId === a.id && (!real || !d.practice))), [picked, setAgent] = useState(''), agent = free.find((a) => a.id === picked) ?? free[0];
  const [plan, setPlan] = useState<Plan>('agent'), [market, setMarket] = useState(t.markets[0]?.symbol ?? ''), [cash, setCash] = useState('10000'), l = useLimits(PRACTICE), n = parseUsd(cash), most = t.real?.most ? BigInt(t.real.most) : undefined, max = wallet === undefined || (most !== undefined && most < wallet) ? most : wallet;
  const swap = (r: boolean) => { setReal(r); setCash(r ? '' : '10000'); l.set(r ? { per: '100', day: '300' } : { per: '1000', day: '2000' }); };
  const bad = !n ? '' : real ? (n < 1_000_000n ? 'Start with at least $1.' : '') : n < 100_000_000n ? 'Practice with at least $100.' : '';
  const go = async () => {
    if (!real) return call('POST', '/trade/desks', { agentId: agent!.id, plan, ...(plan === 'agent' ? {} : { market }), cash: n!.toString(), limits: l.text() });
    await allow(t.real!.contract, n!, setStep, 'open the desk');
    const txHash = await tx({ address: t.real!.contract, abi: RovixTradeAbi, functionName: 'open', args: [agent!.signer, l.value(), plan !== 'agent', n!], patient: true }); setStep('Opening');
    await call('POST', '/trade/desks/real', { agentId: agent!.id, plan, ...(plan === 'agent' ? {} : { market }), txHash });
  };
  return <Dialog title="Open a desk" onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run('go', go, 'The desk is open')) { done(); onClose(); } }}>
    {t.real && <div className="seg" role="radiogroup" aria-label="What money">{([[false, 'Practice'], [true, 'Real money']] as const).map(([v, name]) => <button key={name} type="button" role="radio" aria-checked={real === v} onClick={() => swap(v)}>{name}</button>)}</div>}
    <Field label="Agent">{(p) => <select {...p} value={agent?.id ?? ''} onChange={(e) => setAgent(e.target.value)}>{free.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>}</Field>
    <PlanFields t={t} plan={plan} setPlan={setPlan} market={market} setMarket={setMarket} all />
    {real ? <Money label="Money it can trade with" value={cash} set={setCash} max={max} hint={wallet === 0n ? 'Your wallet has no USDC yet.' : most === undefined ? 'From your wallet.' : `From your wallet. Up to ${formatCents(most)} for one desk.`} /> : <Money label="Pretend money" value={cash} set={setCash} />}
    <Fold title="Change its limits">{l.fields}</Fold>
    {real && <p style={{ marginTop: 14 }}>This is real money, and the agent can lose it. {plan === 'agent' ? 'It signs every trade itself.' : 'You let Rovix make these trades for you.'} You can freeze it or take the money out at any time.</p>}
    {(l.bad || bad || error) && <p className="err" role="alert">{l.bad || bad || error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !!l.bad || !!bad || !n || !agent || (real && max !== undefined && n > max)}><Busy on={busy && step} busy={step}>{real ? `Open with ${n ? usd(n) : 'real money'}` : 'Start practicing'}</Busy></button></div></form></Dialog>;
}

function TestPlan({ t, onClose }: { t: Trade; onClose(): void }) {
  const { busy, error, run } = useAction(), [plan, setPlan] = useState<Plan>('steady'), [market, setMarket] = useState(t.markets[0]?.symbol ?? ''), [cash, setCash] = useState('10000'), l = useLimits(PRACTICE), n = parseUsd(cash), [r, setR] = useState<any>();
  if (r) return <Dialog title="What would have happened" onClose={onClose} wide>
    <ValueLine values={r.values} start={n!.toString()} label="Value each day" />
    <table className="rows"><tbody><tr><th scope="row">Result</th><td className="num">{percent(r.returnBps)}</td></tr><tr><th scope="row">Buying once and holding</th><td className="num">{percent(r.holdBps)}</td></tr><tr><th scope="row">Worst fall on the way</th><td className="num">{percent(r.worstBps)}</td></tr><tr><th scope="row">Trades</th><td className="num">{r.trades}</td></tr></tbody></table>
    <p className="hint" style={{ marginTop: 16 }}>{r.days} days of real closing prices. The past says little about what comes next.</p><div className="row end-row"><button type="button" className="btn quiet" onClick={() => setR(undefined)}>Try another</button></div></Dialog>;
  return <Dialog title="Test a plan on the past" onClose={onClose}><form onSubmit={(e) => { e.preventDefault(); void run('Testing', async () => setR(await call('POST', '/trade/backtest', { plan, market, cash: n!.toString(), limits: l.text() }))); }}>
    <PlanFields t={t} plan={plan} setPlan={setPlan} market={market} setMarket={setMarket} all={false} /><Money label="Pretend money" value={cash} set={setCash} /><Fold title="Change its limits">{l.fields}</Fold>
    {(l.bad || error) && <p className="err" role="alert">{l.bad || error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !!l.bad || !n}><Busy on={busy} busy="Testing">Test it</Busy></button></div></form></Dialog>;
}

export function DeskPage({ id }: { id: string }) {
  const { tx } = useRovix(), { data: d, error: gone, reload } = useLoad<FullDesk>(`/trade/desks/${id}`), { busy, error, run } = useAction(), [open, setOpen] = useState<'close' | 'link' | 'limits' | 'add' | 'out' | null>(null), [selling, setSelling] = useState<Holding | null>(null), shut = () => { setOpen(null); setSelling(null); reload(); };
  if (gone && !d) return <Empty title="No desk here"><p>It may have been closed.</p><Link className="btn quiet" href="/app/trade">All desks</Link></Empty>;
  if (!d) return <Skeleton />;
  const change = (b: object, done: string) => run('Working', async () => { await call('PATCH', `/trade/desks/${id}`, b); reload(); }, done), [tone, word] = stateOf(d), l = d.limits, real = !d.practice;
  const chain = (functionName: string, args: unknown[], done: string) => run('Confirm in your wallet', async () => { await tx({ address: d.address!, abi: RovixDeskAbi, functionName, args }); reload(); }, done);
  return <>
    <p><Link className="link" href="/app/trade">All desks</Link></p>
    <div className="head" style={{ marginTop: 20 }}><h1 className="d d2">{d.name}</h1></div><p className="lede">{planOf(d)}. {real ? 'Real money.' : 'Pretend money, live prices.'}</p><p className="row" style={{ marginTop: 12 }}><span className={`tag ${tone}`}>{word}</span></p>
    <dl className="reads"><div><dt>Worth</dt><dd>{formatCents(d.value)}</dd></div><div><dt>{d.made[0] === '-' ? 'Lost' : 'Made'}</dt><dd>{formatCents(d.made.replace('-', ''))}, {percent(d.returnBps)}</dd></div><div><dt>Cash</dt><dd>{formatCents(d.cash)}</dd></div></dl>
    <ValueLine values={d.values} start={real ? '0' : d.start} label={real ? 'Made or lost by each day' : 'Value each day'} />
    {error && <p className="err" role="alert">{error}</p>}
    {!!d.holdings.length && <section className="block" aria-labelledby="holds"><h2 id="holds" className="d d3" style={{ marginBottom: 12 }}>Holding</h2><table className={`rows${real ? ' acts' : ''}`}><tbody>{d.holdings.map((h) => <tr key={h.market}><th scope="row">{units(h.units)} {h.market}</th><td>{h.cost && `Paid ${formatCents(h.cost)}`}{real && h.value && `${h.cost ? ', now' : 'Now'} ${formatCents(h.value)}`}</td>{real ? <td><button type="button" className="btn small quiet" onClick={() => setSelling(h)}>Sell</button></td> : <td className="num">{h.value ? formatCents(h.value) : 'No price now'}</td>}</tr>)}</tbody></table></section>}
    <section className="block" aria-labelledby="man"><h2 id="man" className="d d3" style={{ marginBottom: 12 }}>Manage</h2><table className="rows acts"><tbody>
      {d.wrongKey && <tr><th scope="row">Its setup</th><td>This agent has a new setup, which the desk does not know yet.</td><td><button type="button" className="btn small blue" disabled={!!busy} onClick={() => chain('setSigner', [d.signer], 'It can trade again')}>Allow it</button></td></tr>}
      {real && <tr><th scope="row">Money</th><td>From your wallet, and back to it.</td><td><div className="row"><button type="button" className="btn small quiet" onClick={() => setOpen('add')}>Add</button><button type="button" className="btn small quiet" onClick={() => setOpen('out')}>Take out</button></div></td></tr>}
      <tr><th scope="row">Freeze</th><td>Stops every trade right away.</td><td><button type="button" className={`btn small ${d.frozen ? 'blue' : 'quiet'}`} disabled={!!busy} onClick={() => (d.frozenOnBase ? chain('setFrozen', [false], 'It can trade again') : change({ frozen: !d.frozen }, d.frozen ? 'It can trade again' : 'Frozen'))}>{d.frozen ? 'Let it trade' : 'Freeze'}</button></td></tr>
      <tr><th scope="row">Limits</th><td>{usd(l.perTrade)} a trade, {usd(l.daily)} a day. Stops buying after losing {l.monthlyLossBps / 100}% in a month.</td><td><button type="button" className="btn small quiet" onClick={() => setOpen('limits')}>Change</button></td></tr>
      <tr><th scope="row">Public page</th><td>{d.public ? 'Anyone with the link can see how it does.' : 'Only you can see it.'}</td><td><div className="row">{d.public && <button type="button" className="btn small quiet" onClick={() => setOpen('link')}>Link</button>}<button type="button" className="btn small quiet" disabled={!!busy} onClick={() => change({ public: !d.public }, d.public ? 'Only you can see it now' : 'Its page is public')}>{d.public ? 'Make private' : 'Make public'}</button></div></td></tr>
      {real && <tr><th scope="row">On Base</th><td><Addr value={d.address!} /></td><td /></tr>}
      <tr><th scope="row">Close</th><td>{real ? 'Sells everything and sends the money to your wallet.' : 'Ends this desk, so you can start over.'}</td><td><button type="button" className="btn small quiet" onClick={() => setOpen('close')}>Close desk</button></td></tr>
    </tbody></table></section>
    <section className="block" aria-labelledby="fills"><h2 id="fills" className="d d3" style={{ marginBottom: 12 }}>Trades</h2>{!d.fills.length ? <p className="lede">{d.plan === 'agent' ? 'None yet. Ask your agent to trade, or call it from your code.' : 'None yet. It looks once a day.'} {d.plan === 'agent' && <Link className="link" href="/docs/trade">How to</Link>}</p>
      : <table className="rows hist"><thead className="sr"><tr><th>Trade</th><th>When</th><th>Amount</th></tr></thead><tbody>{d.fills.slice(0, 12).map((f) => <tr key={f.id}><th scope="row">{f.side === 'buy' ? 'Bought' : 'Sold'} {units(f.units)} {f.market}{f.gain !== null && <span className="hint"> ({f.gain[0] === '-' ? 'lost' : 'made'} {formatCents(f.gain.replace('-', ''))})</span>}</th><td>{when(f.at)}{f.txHash && <>, <Addr value={f.txHash} kind="tx" /></>}</td><td className="num">{formatCents(f.usd)}</td></tr>)}</tbody></table>}</section>
    {open === 'limits' && <ChangeLimits d={d} onClose={shut} />}{open === 'add' && <AddMoney d={d} onClose={shut} />}{open === 'out' && <TakeOut d={d} onClose={shut} />}{selling && <Sell d={d} h={selling} onClose={shut} />}
    {open === 'link' && <Dialog title="Public page" onClose={() => setOpen(null)}><p>It shows the agent&rsquo;s name, its trades and how it does. It never says whose it is.{!d.practice && ' Real trades are on Base, though, so someone could match them to your wallet.'}</p><div className="row" style={{ marginTop: 16 }}><code className="m addr">{`${location.origin}/analytics/trade/${id}`}</code><Copy text={`${location.origin}/analytics/trade/${id}`} label="Copy link" main /></div></Dialog>}
    {open === 'close' && <Close d={d} onClose={() => setOpen(null)} />}
  </>;
}

function ChangeLimits({ d, onClose }: { d: FullDesk; onClose(): void }) {
  const { tx } = useRovix(), { busy, error, run } = useAction(), l = useLimits(d.limits), busyText = d.practice ? 'Saving' : 'Confirm in your wallet';
  return <Dialog title="Limits" onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run(busyText, () => (d.practice ? call('PATCH', `/trade/desks/${d.id}`, { limits: l.text() }) : tx({ address: d.address!, abi: RovixDeskAbi, functionName: 'setLimits', args: [l.value()] })), 'Limits updated')) onClose(); }}>{l.fields}
    {(l.bad || error) && <p className="err" role="alert">{l.bad || error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !!l.bad}><Busy on={busy} busy={busyText}>Save limits</Busy></button></div></form></Dialog>;
}
function AddMoney({ d, onClose }: { d: FullDesk; onClose(): void }) {
  const { tx } = useRovix(), { busy, error, run } = useAction(), allow = useAllow(), have = useWalletUsdc(), [v, set] = useState(''), [step, setStep] = useState(''), n = parseUsd(v);
  const go = async () => { await allow(d.address!, n!, setStep, 'add it'); await tx({ address: d.address!, abi: RovixDeskAbi, functionName: 'deposit', args: [n!], patient: true }); };
  return <Dialog title={`Add money to ${d.name}`} onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run('go', go, `${usd(n!)} added`)) onClose(); }}>
    <Money label="Amount" value={v} set={set} max={have} hint={have === 0n ? 'Your wallet has no USDC yet.' : 'From your wallet. Its limits stay the same.'} />{error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !n || (have !== undefined && n > have)}><Busy on={busy && step} busy={step}>Add {n ? usd(n) : 'money'}</Busy></button></div></form></Dialog>;
}
function TakeOut({ d, onClose }: { d: FullDesk; onClose(): void }) {
  const { tx, data, health } = useRovix(), { busy, error, run } = useAction(), [v, set] = useState(''), n = parseUsd(v), max = BigInt(d.cash), to = data!.account.owner, send = (functionName: string, args: unknown[], done: string) => run(functionName, () => tx({ address: d.address!, abi: RovixDeskAbi, functionName, args }), done);
  return <Dialog title="Take money out" onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await send('withdraw', [health.contracts.usdc, n!, to], `${usd(n!)} is back in your wallet`)) onClose(); }}>
    <Money label="Amount" value={v} set={set} max={max} hint={d.holdings.length ? 'From its cash. Sell what it holds first to take out more.' : 'Goes to your wallet.'} />
    {!!d.holdings.length && <Fold title="Take out what it holds, unsold"><p style={{ marginBottom: 14 }}>Sends its cash and everything it holds to your wallet as they are. This works even when nothing can be sold.</p><button type="button" className="btn small quiet" disabled={!!busy} onClick={async () => { if (await send('withdrawAll', [to], 'All of it is in your wallet')) onClose(); }}><Busy on={busy === 'withdrawAll' ? 'Confirm in your wallet' : null} busy="Confirm in your wallet">Take out all of it</Busy></button></Fold>}
    {error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !n || n > max}><Busy on={busy === 'withdraw' ? 'Confirm in your wallet' : null} busy="Confirm in your wallet">Take out {n ? usd(n) : ''}</Busy></button></div></form></Dialog>;
}
function Sell({ d, h, onClose }: { d: FullDesk; h: Holding; onClose(): void }) {
  const { tx } = useRovix(), { busy, error, run } = useAction(), [part, setPart] = useState(100), raw = (BigInt(h.raw!) * BigInt(part)) / 100n;
  return <Dialog title={`Sell ${h.market}`} onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run('Confirm in your wallet', async () => { const now = (await call<FullDesk>('GET', `/trade/desks/${d.id}`)).holdings.find((x) => x.market === h.market); const txHash = await tx({ address: d.address!, abi: RovixDeskAbi, functionName: 'sell', args: [h.token, raw, now?.raw ? (BigInt(now.least ?? 0) * raw) / BigInt(now.raw) : 0n] }); await call('POST', `/trade/desks/${d.id}/sold`, { txHash }).catch(() => {}); }, `${h.market} sold`)) onClose(); }}>
    <Field label="How much" hint={h.value ? `About ${formatCents((BigInt(h.value) * BigInt(part)) / 100n)}. It stays on the desk as cash.` : 'It stays on the desk as cash.'}>{(p) => <select {...p} value={part} onChange={(e) => setPart(Number(e.target.value))}><option value={100}>All of it</option><option value={50}>Half</option><option value={25}>A quarter</option></select>}</Field>
    {error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy}><Busy on={busy} busy="Confirm in your wallet">Sell</Busy></button></div></form></Dialog>;
}
function Close({ d, onClose }: { d: FullDesk; onClose(): void }) {
  const { tx, data } = useRovix(), { busy, error, run } = useAction(), text = d.practice ? 'Closing' : 'Confirm in your wallet';
  const go = async () => { if (!d.practice && BigInt(d.value) > 0n) { const now = await call<FullDesk>('GET', `/trade/desks/${d.id}`); await tx({ address: d.address!, abi: RovixDeskAbi, functionName: 'sellAllAndWithdraw', args: [data!.account.owner, now.holdings.reduce((n, h) => n + BigInt(h.least ?? 0), BigInt(now.cash))] }); } await call('PATCH', `/trade/desks/${d.id}`, { close: true }); };
  return <Dialog title="Close this desk?" onClose={onClose}><p>{d.practice ? 'Its trades and public page go away for good. No real money is involved.' : `It sells what it holds, and about ${formatCents(d.value)} goes to your wallet. Its trades and public page go away here, and stay on Base.`}</p>
    {error && <p className="err" role="alert">{error}{!d.practice && ' You can also take it all out unsold, under Take out.'}</p>}<div className="row end-row"><button type="button" className="btn stop" disabled={!!busy} onClick={async () => { if (await run(text, go, 'The desk is closed')) window.location.assign('/app/trade'); }}><Busy on={busy} busy={text}>Close desk</Busy></button></div></Dialog>;
}
