'use client';
import Link from 'next/link';
import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { formatCents } from '@/lib/money';
import { call, useAction, useLoad, useRovix, type Agent } from './state';
import { Busy, Copy, Dialog, Field, Skeleton, useAsked, usd, when } from './ui';
import { stockUsd, useStocks } from './use-stocks';

const NewAgent = lazy(() => import('./new-agent').then((m) => ({ default: m.NewAgent })));
interface App { id: string; name: string; agentId: string | null; agentName: string | null; createdAt: string; lastUsedAt: string | null }
const round = (v: string) => usd(v).replace(/\.00$/, '');

function Address() {
  const [url, setUrl] = useState(''); useEffect(() => setUrl(`${location.origin}/mcp`), []);
  return <div className="row" style={{ marginTop: 16 }}><code className="m addr">{url}</code><Copy text={url} label="Copy address" main /></div>;
}
const Steps = () => <>
  <ol className="steps-in"><li>In Claude, open <b>Customize</b>, then <b>Connectors</b>, and add a custom connector.</li><li>Paste this address.</li></ol>
  <Address />
</>;
const Plans = () => <p className="hint" style={{ marginTop: 14 }}>Works on every Claude plan. ChatGPT takes the same address under <b>Plugins</b>, but may only let business plans pay.</p>;

/** An agent for apps that connect by link is ready. All that is left happens in the app. */
export function LinkAgent({ a, onClose }: { a: Agent; onClose(): void }) {
  return <Dialog title={`${a.name} is ready`} onClose={onClose} wide>
    <Steps /><ol className="steps-in" start={3}><li>It brings you back here. Choose <b>Look and pay</b>, then <b>{a.name}</b>.</li><li>Ask Claude: <b>What can you spend on Rovix?</b></li></ol>
    <Plans /><div className="row end-row"><button type="button" className="btn quiet" onClick={onClose}>Done</button></div>
  </Dialog>;
}

/** What an app may do: look, or look and pay as one agent. Nothing is chosen until the owner chooses it. */
function Choice({ app, value, set }: { app: string; value: string | null | undefined; set(v: string | null | undefined, done?: Agent): void }) {
  const { data } = useRovix(), stocks = useStocks(), mine = data!.agents.filter((x) => x.hosted && x.status !== 'disabled'), [pays, setPays] = useState(value === undefined ? undefined : value !== null), [adding, setAdding] = useState(false), a = mine.find((x) => x.id === value);
  const choose = (p: boolean) => { setPays(p); set(p ? mine[0]?.id : null); };
  return <>
    <div className="seg" role="radiogroup" aria-label={`What ${app} may do`}>{([[true, 'Look and pay'], [false, 'Only look']] as const).map(([v, t]) => <button key={t} type="button" role="radio" aria-checked={pays === v} onClick={() => choose(v)}>{t}</button>)}</div>
    {pays && (mine.length ? <><Field label="Pays as" hint={a && `Can spend ${formatCents(BigInt(a.available) + stockUsd(stocks, a))}. Up to ${round(a.limits.perPayment)} a payment and ${round(a.limits.daily)} a day. You can change that on its page.`}>{(p) => <select {...p} value={value ?? ''} onChange={(e) => (e.target.value === 'new' ? setAdding(true) : set(e.target.value))}>{mine.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}<option value="new">A new agent</option></select>}</Field></>
      : <div className="row" style={{ margin: '4px 0 20px' }}><button type="button" className="btn blue" onClick={() => setAdding(true)}>Give {app} its own money</button></div>)}
    {adding && <Suspense fallback={null}><NewAgent app={app} onMade={(x) => { setPays(true); set(x.id, x); }} onClose={() => setAdding(false)} /></Suspense>}
  </>;
}

/** Claude, ChatGPT and other apps that can use this account. */
export function AppsRow() {
  const { data, reload } = useLoad<{ connections: App[] }>('/connections'), [open, setOpen] = useAsked('apps'), n = data?.connections.length ?? 0;
  return <><tr><th scope="row">Connected apps</th><td>{n ? data!.connections.map((x) => x.name).slice(0, 3).join(', ') : 'Use this account from Claude or ChatGPT.'}</td><td><button type="button" className="btn small quiet" onClick={() => setOpen(true)}>{n ? 'Manage' : 'Connect'}</button></td></tr>
    {open && <Apps apps={data?.connections} reload={reload} onClose={() => setOpen(false)} />}</>;
}
function Apps({ apps, reload, onClose }: { apps?: App[]; reload(): void; onClose(): void }) {
  const { busy, error, run } = useAction(), [edit, setEdit] = useState<App | null>(null), [pick, setPick] = useState<string | null>();
  if (edit) return <Dialog title={`What ${edit.name} may do`} onClose={() => setEdit(null)}>
    <Choice app={edit.name} value={edit.agentId} set={(v) => setPick(v)} />
    {error && <p className="err" role="alert">{error}</p>}
    <div className="row end-row"><button type="button" className="btn blue" disabled={!!busy || pick === undefined || pick === edit.agentId} onClick={async () => { if (await run('Saving', async () => { await call('PATCH', `/connections/${edit.id}`, { agentId: pick }); reload(); }, pick ? `${edit.name} can pay` : `${edit.name} can only look`)) setEdit(null); }}><Busy on={busy} busy="Saving">Save</Busy></button></div>
  </Dialog>;
  return <Dialog title="Connected apps" onClose={onClose} wide>
    {error && <p className="err" role="alert">{error}</p>}
    {!!apps?.length && <table className="rows acts" style={{ marginBottom: 28 }}><tbody>{apps.map((x) => <tr key={x.id}><th scope="row">{x.name}</th><td>{x.agentName ? `Pays as ${x.agentName}.` : 'Only looks.'} Last used {when(x.lastUsedAt ?? x.createdAt)}</td><td><div className="row"><button type="button" className="btn small quiet" onClick={() => { setPick(undefined); setEdit(x); }}>Change</button><button type="button" className="btn small quiet" disabled={!!busy} onClick={() => run(x.id, async () => { await call('DELETE', `/connections/${x.id}`); reload(); }, `${x.name} is disconnected`)}>Disconnect</button></div></td></tr>)}</tbody></table>}
    <Steps /><Plans />
  </Dialog>;
}

const WAITING = 'rovix-app-asking';
/** An app is still waiting for its answer, and its owner went off to add money or read something. */
export function Asking() {
  const [to, setTo] = useState<{ name: string; to: string }>();
  useEffect(() => { try { const v = JSON.parse(sessionStorage.getItem(WAITING) ?? 'null'); if (v && Date.now() - v.at < 30 * 60_000) setTo(v); } catch {} }, []);
  return to ? <p className="alarm quiet">{to.name} is waiting for your answer. <Link href={to.to}>Carry on</Link></p> : null;
}
const forget = () => { try { sessionStorage.removeItem(WAITING); } catch {} };

/** An app has sent the owner here to ask. Nothing is shared until they say so. */
export function Allow() {
  const { data } = useRovix(), { busy, error, run } = useAction(), [who, setWho] = useState<{ name: string; goesTo: string }>(), [bad, setBad] = useState(''), [pick, setPick] = useState<string | null>(), [made, setMade] = useState<Agent>();
  const ask = useMemo(() => Object.fromEntries(new URLSearchParams(typeof location === 'undefined' ? '' : location.search)), []);
  useEffect(() => { const { scope: _, ...a } = ask; call<{ name: string; goesTo: string }>('POST', '/allow/describe', a).then((w) => { setWho(w); try { sessionStorage.setItem(WAITING, JSON.stringify({ name: w.name, to: `${location.pathname}${location.search}`, at: Date.now() })); } catch {} }).catch((e) => setBad(e.message)); }, [ask]);
  if (bad || !data) return <><h1 className="d d2">This link does not work</h1><p className="lede">{bad}</p><p><Link className="btn quiet" href="/app">Go to Overview</Link></p></>;
  if (!who) return <Skeleton rows={3} />;
  const as = pick ? data.agents.find((x) => x.id === pick) ?? made : undefined;
  return <div style={{ maxWidth: 720 }}>
    <h1 className="d d2">Connect {who.name}?</h1>
    <p className="lede">Only say yes if you just asked for this in {who.name}.</p>
    <Choice app={who.name} value={pick} set={(v, a) => { setPick(v); if (a) setMade(a); }} />
    <table className="rows allow" style={{ margin: '28px 0' }}><tbody>
      <tr><th scope="row">It can</th><td>See your balance, agents, limits and payments. Pause an agent.{as && <> Pay as <b>{as.name}</b>, inside its limits, without asking you here each time.</>}</td></tr>
      <tr><th scope="row">It can never</th><td>{as ? 'Withdraw, raise a limit, or spend money you did not give that agent.' : 'Pay, withdraw, raise a limit or resume an agent.'}</td></tr>
      <tr><th scope="row">You go back to</th><td className="m">{who.goesTo}</td></tr>
    </tbody></table>
    {error && <p className="err" role="alert">{error}</p>}
    <div className="row"><button type="button" className="btn blue" disabled={!!busy || pick === undefined} onClick={() => run('Connecting', async () => { const { scope: _, ...a } = ask, r = await call('POST', '/allow', { ...a, agentId: pick }); forget(); location.assign(r.to); })}><Busy on={busy} busy="Connecting">Connect</Busy></button><Link className="btn quiet" href="/app" onClick={forget}>No, go to Overview</Link></div>
  </div>;
}
