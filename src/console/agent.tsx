'use client';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { encodeFunctionData, getAddress, isAddress, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { RovixAccountAbi } from '@contracts/abi';
import { packed } from '@/content/site';
import { formatCents, formatUsd, parseUsd } from '@/lib/money';
import type { Category } from '@/lib/policy';
import { call, useAction, useRovix, type Agent } from './state';
import { LimitFields, START, limitError, onChain, parsePayees, type LimitForm } from './limits';
import { ConnectAgent, keep, type Fresh } from './connect-agent';
import { GiveMoney, settleAi, useChange } from './funds';
import { MakePublic } from './identity';
import { LinkAgent } from './apps';
import { AiKey, CallTable } from './models';
import { PaymentTable } from './payments';
import { StockBudget } from './stocks';
import { stockUsd, stockWorth, useStocks } from './use-stocks';
import { Addr, Busy, Copy, Dialog, Empty, Field, Fold, Gauge, Money, Tag, stateOf, usd, useAsked } from './ui';

const plain = (v: string) => formatUsd(v, { symbol: false }).replace(/,/g, '').replace(/\.00$/, '');
const formOf = (a: Agent): LimitForm => ({ per: plain(a.limits.perPayment), day: plain(a.limits.daily), month: plain(a.limits.monthly), only: a.limits.approvedPayeesOnly, payees: a.payees.join('\n'), categories: a.categories as Category[] | null, models: a.limits.models, ai: a.limits.models ? plain(a.limits.modelsDaily) : START.ai });

export function AgentPage({ id }: { id: string }) {
  const { data, tx, refresh, health } = useRovix(), stocks = useStocks(), a = data!.agents.find((x) => x.id === id), { busy, error, run } = useAction();
  const [f, setF] = useState<LimitForm | null>(null), [open, setOpen] = useState<'share' | 'key' | 'close' | 'name' | 'move' | 'ai' | 'stock' | 'public' | 'change' | 'link' | null>(null), [link, setLink] = useAsked('link'), change = useChange(a?.signer);
  const start = useMemo(() => (a ? formOf(a) : null), [a && JSON.stringify([a.limits, a.payees, a.categories])]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setF(start); }, [start]);
  if (!a) return <Empty title="No agent here"><p>This link does not match one of your agents.</p><Link className="btn quiet" href="/app/agents">All agents</Link></Empty>;
  if (!f || !start) return null;

  const acct = { address: data!.account.address, abi: RovixAccountAbi }, idn = BigInt(a.number), closed = a.status === 'disabled';
  const dirty = JSON.stringify(f) !== JSON.stringify(start), bad = dirty ? limitError(f) || (f.categories?.length === 0 ? 'Choose at least one type of service, or allow all of them.' : '') : '';
  const save = () => run('Confirm in your wallet', async () => {
    const enc = (functionName: any, args: any) => encodeFunctionData({ abi: RovixAccountAbi, functionName, args }), calls: Hex[] = [];
    if (f.per !== start.per || f.day !== start.day || f.month !== start.month || f.only !== start.only || f.models !== start.models || f.ai !== start.ai) calls.push(enc('setLimits', [idn, onChain(f)]));
    const want = parsePayees(f.payees).ok, add = want.filter((x) => !a.payees.includes(x)), gone = a.payees.filter((x) => !want.includes(x));
    if (add.length) calls.push(enc('setPayees', [idn, add, true])); if (gone.length) calls.push(enc('setPayees', [idn, gone, false]));
    if (JSON.stringify(f.categories) !== JSON.stringify(start.categories)) await call('PATCH', `/agents/${a.id}`, { categories: f.categories });
    if (calls.length) await tx({ ...acct, functionName: 'multicall', args: [calls] }); else await refresh();
  }, 'Limits updated');
  const status = (functionName: string, done: string) => run('Confirm in your wallet', () => tx({ ...acct, functionName, args: [idn] }), done);
  const hold = (held: boolean) => run('Working', async () => { await call('PATCH', `/agents/${a.id}`, { held }); await refresh(); }, held ? `${a.name} is paused` : `${a.name} can spend again`);
  const day = Number(a.limits.daily);

  return (
    <>
      <p><Link className="link" href="/app/agents">All agents</Link></p>
      <header className="agent-top">
        <Gauge left={Number(a.available) + Number(a.credits) + Number(stockUsd(stocks, a))} whole={Math.max(Number(a.allocated) + Number(a.credits) + Number(stockUsd(stocks, a)), 1)} used={day ? Number(a.spentToday) / day : 0} off={a.status !== 'active'} />
        <div><h1 className="d d2">{a.name}</h1>{a.purpose && <p className="lede">{a.purpose}</p>}<p className="row" style={{ marginTop: 12 }}><Tag s={stateOf(a) === 'empty' && stockWorth(stocks, a).length ? 'active' : stateOf(a)} /></p></div>
        <dl className="reads"><div><dt>Can spend</dt><dd>{formatCents(BigInt(a.available) + BigInt(a.credits) + stockUsd(stocks, a) + change)}</dd></div><div><dt>Today</dt><dd>{formatCents(a.spentToday)}</dd></div><div><dt>In total</dt><dd>{formatCents(a.spentTotal)}</dd></div></dl>
      </header>
      {closed ? <p className="lede">This agent is closed. Its money is back in your account.</p> : <>
        <section aria-labelledby="lim" className="block"><div className="head"><h2 id="lim" className="d d3">Limits</h2></div>
          <LimitFields f={f} set={setF} />
          {(bad || error) && <p className="err" role="alert">{bad || error}</p>}
          {dirty && <div className="row savebar on"><button type="button" className="btn blue" disabled={!dirty || !!bad || !!busy} onClick={save}><Busy on={busy} busy="Confirm in your wallet">Save limits</Busy></button><button type="button" className="btn quiet" onClick={() => setF(start)} disabled={!!busy}>Undo changes</button></div>}
        </section>
        <section className="block" aria-labelledby="man"><div className="head"><h2 id="man" className="d d3">Manage</h2></div>
          <table className="rows acts"><tbody>
            <tr><th scope="row">Its money</th><td>{formatCents(a.allocated)}{a.reserved !== '0' && `, ${usd(a.reserved)} of it being paid now`}</td><td><div className="row"><button type="button" className={`btn small ${a.allocated === '0' ? 'blue' : 'quiet'}`} onClick={() => setOpen('share')}>{a.allocated === '0' ? 'Give it money' : 'Change'}</button>{data!.agents.filter((x) => x.status !== 'disabled').length > 1 && <button type="button" className="btn small quiet" onClick={() => setOpen('move')}>Move to another</button>}</div></td></tr>
            {health.models && a.limits.models && <tr><th scope="row">AI models</th><td>{a.aiKey ? `Key ending in ${a.aiKey}.` : 'It has no key yet.'}</td><td><button type="button" className="btn small quiet" onClick={() => setOpen('ai')}>{a.aiKey ? 'New key' : 'Make its key'}</button></td></tr>}
            {!!stocks?.holdings.length && <tr><th scope="row">Stocks</th><td>{stockWorth(stocks, a).join(', ') || 'It cannot pay with them yet.'}</td><td><button type="button" className="btn small quiet" onClick={() => setOpen('stock')}>Change</button></td></tr>}
            {change >= 10_000n && <tr><th scope="row">Left over</th><td>{formatCents(change)} in its own wallet, left from paying for calls. The next ones use it first.</td><td><button type="button" className="btn small quiet" disabled={!!busy} onClick={() => (a.hosted ? run('Sending it back', async () => { await call('POST', `/agents/${a.id}/change`, {}); await refresh(true); }, `${formatCents(change)} is back in your account`) : setOpen('change'))}><Busy on={busy} busy="Sending it back">Get it back</Busy></button></td></tr>}
            {a.hosted && <tr><th scope="row">Where it runs</th><td>Claude, ChatGPT or another app you connect by link.</td><td><button type="button" className="btn small quiet" onClick={() => setOpen('link')}>Connect one</button></td></tr>}
            <tr><th scope="row">Setup</th><td>{a.hosted ? 'To run it on your own computer instead. Connected apps can then no longer pay with it.' : 'To move it to another app, or if its setup may have leaked.'}</td><td><button type="button" className="btn small quiet" onClick={() => setOpen('key')}>New setup</button></td></tr>
            <tr><th scope="row">Pause</th><td>Stops its payments right away.</td><td><button type="button" className={`btn small ${a.status === 'held' ? 'blue' : 'quiet'}`} disabled={!!busy || a.status === 'suspended'} onClick={() => hold(a.status !== 'held')}>{a.status === 'held' ? 'Resume' : 'Pause'}</button></td></tr>
          </tbody></table>
          <Fold title="Lock, rename or close"><table className="rows acts"><tbody>
            <tr><th scope="row">Name and purpose</th><td>Only you see these.</td><td><button type="button" className="btn small quiet" onClick={() => setOpen('name')}>Edit</button></td></tr>
            <tr><th scope="row">Its address</th><td><Addr value={a.signer} /></td><td><Copy text={a.signer} /></td></tr>
            {health.registry && <tr><th scope="row">Public record</th><td>{a.identity ? <>Agent {a.identity} on ERC-8004. <Link className="link" href={`/analytics/${a.id}`}>See its page</Link></> : 'Off. Turn it on to give this agent a public name and a daily statement on Base.'}</td><td>{!a.identity && <button type="button" className="btn small quiet" onClick={() => setOpen('public')}>Make public</button>}</td></tr>}
            <tr><th scope="row">Lock</th><td>For a leaked setup. Stops it even outside Rovix.</td><td><button type="button" className={`btn small ${a.status === 'suspended' ? 'blue' : 'quiet'}`} disabled={!!busy} onClick={() => (a.status === 'suspended' ? status('resumeAgent', `${a.name} can spend again`) : status('suspendAgent', `${a.name} is locked`))}>{a.status === 'suspended' ? 'Unlock' : 'Lock'}</button></td></tr>
            <tr><th scope="row">Close agent</th><td>Permanent. Its money comes back to you.</td><td><button type="button" className="btn small quiet" onClick={() => setOpen('close')}>Close agent</button></td></tr>
          </tbody></table></Fold>
        </section></>}
      {a.aiCalls > 0 && <section className="block" aria-labelledby="calls"><div className="head"><h2 id="calls" className="d d3">AI calls</h2></div><CallTable agent={a.id} limit={4} /></section>}
      <section className="block" aria-labelledby="pays"><div className="head"><h2 id="pays" className="d d3">Payments</h2></div><PaymentTable agent={a.id} limit={6} /><p style={{ marginTop: 18 }}><Link className="link" href="/app/payments">All payments</Link></p></section>

      {open === 'ai' && <AiKey a={a} onClose={() => setOpen(null)} />}
      {open === 'public' && <MakePublic a={a} onClose={() => setOpen(null)} />}
      {open === 'stock' && <StockBudget a={a} onClose={() => setOpen(null)} />}
      {open === 'share' && <GiveMoney a={a} onClose={() => setOpen(null)} />}
      {(open === 'link' || link) && a.hosted && <LinkAgent a={a} onClose={() => { setOpen(null); setLink(false); }} />}
      {open === 'change' && <Dialog title={`Get ${formatCents(change)} back`} onClose={() => setOpen(null)}><p>Only {a.name} holds the key to its own wallet, so it has to send this back itself. It costs no gas. Paste this to it:</p><div className="row" style={{ marginTop: 16 }}><code className="m addr">Use rovix_return_change</code><Copy text="Use rovix_return_change" label="Copy" main /></div><p className="hint" style={{ marginTop: 14, overflowWrap: 'anywhere' }}>If it does not know that tool, its setup has an older link. Replace the link with {`${typeof location === 'undefined' ? '' : location.origin}${packed('mcp')}`} and restart it. Keep the same setup, because a new one has a new wallet.</p></Dialog>}
      {open === 'move' && <MoveDialog a={a} onClose={() => setOpen(null)} />}
      {open === 'name' && <NameDialog a={a} onClose={() => setOpen(null)} />}
      {open === 'key' && <KeyDialog a={a} change={change} onClose={() => setOpen(null)} />}
      {open === 'close' && <Dialog title={`Close ${a.name}?`} onClose={() => setOpen(null)}><p>It stops for good and cannot be reopened. {usd(a.allocated)} returns to your account.{a.credits !== '0' && ` Its ${usd(a.credits)} in credits stay with its key until you take them back under Credits.`}{change >= 10_000n && ` The ${formatCents(change)} in its own wallet does not. ${a.hosted ? 'Get it back' : 'Ask it to send that back'} first.`}</p>{error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button type="button" className="btn stop" disabled={!!busy} onClick={async () => { if (await run('Confirm in your wallet', async () => { await settleAi([a]); await tx({ ...acct, functionName: 'disableAgent', args: [idn] }); }, `${a.name} is closed`)) setOpen(null); }}><Busy on={busy} busy="Confirm in your wallet">Close agent</Busy></button></div></Dialog>}
    </>
  );
}

function MoveDialog({ a, onClose }: { a: Agent; onClose(): void }) {
  const { data, tx } = useRovix(), { busy, error, run } = useAction(), others = data!.agents.filter((x) => x.id !== a.id && x.status !== 'disabled'), [to, setTo] = useState(others[0]?.id), [v, set] = useState(''), n = parseUsd(v), max = BigInt(a.available), t = others.find((x) => x.id === to);
  return <Dialog title={`Move money from ${a.name}`} onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run('Confirm in your wallet', () => tx({ address: data!.account.address, abi: RovixAccountAbi, functionName: 'moveAllocation', args: [BigInt(a.number), BigInt(t!.number), n!] }), `${usd(n!)} moved to ${t!.name}`)) onClose(); }}>
    <Field label="To">{(p) => <select {...p} value={to} onChange={(e) => setTo(e.target.value)}>{others.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}</Field><Money label="Amount" value={v} set={set} max={max} />{error && <p className="err" role="alert">{error}</p>}
    <div className="row end-row"><button className="btn blue" disabled={!!busy || !n || n > max || !t}><Busy on={busy} busy="Confirm in your wallet">Move money</Busy></button></div></form></Dialog>;
}
function NameDialog({ a, onClose }: { a: Agent; onClose(): void }) {
  const { refresh } = useRovix(), { busy, error, run } = useAction(), [name, setName] = useState(a.name), [purpose, setPurpose] = useState(a.purpose);
  return <Dialog title="Name and purpose" onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run('Saving', async () => { await call('PATCH', `/agents/${a.id}`, { name, purpose }); await refresh(); }, 'Saved')) onClose(); }}>
    <Field label="Name">{(p) => <input {...p} maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />}</Field><Field label="What it is for">{(p) => <input {...p} maxLength={140} value={purpose} onChange={(e) => setPurpose(e.target.value)} />}</Field>{error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !name.trim()}><Busy on={busy} busy="Saving">Save</Busy></button></div></form></Dialog>;
}
function KeyDialog({ a, change, onClose }: { a: Agent; change: bigint; onClose(): void }) {
  const { data, tx } = useRovix(), { busy, error, run } = useAction(), key = useMemo(() => generatePrivateKey(), []), [own, setOwn] = useState(''), [fresh, setFresh] = useState<Fresh | null>(null), signer = own || privateKeyToAccount(key).address;
  if (fresh) return <ConnectAgent a={a} fresh={fresh} onClose={onClose} />;
  const go = async () => {
    const f: Fresh = { signer: getAddress(signer), key, name: a.name, purpose: a.purpose, categories: a.categories as Category[] | null }; if (!own) keep(f);
    if (await run('Confirm in your wallet', () => tx({ address: data!.account.address, abi: RovixAccountAbi, functionName: 'changeSigner', args: [BigInt(a.number), getAddress(signer)] }), 'The old setup no longer works')) { if (own) onClose(); else setFresh(f); }
  };
  return <Dialog title={`New setup for ${a.name}`} onClose={onClose}><p>The old one stops working as soon as you confirm, and so does its key for AI models. Its money and limits stay the same.</p>{a.credits !== '0' && <p style={{ marginTop: 10 }}>Its {usd(a.credits)} in credits stay tied to the old setup. If that has leaked, take them back under Credits first.</p>}
    {change >= 10_000n && <p style={{ marginTop: 10 }}>The {formatCents(change)} in its own wallet stays with the old setup. {a.hosted ? 'Get it back' : 'Ask it to send that back'} first.</p>}
    <Fold title="My agent has its own key"><Field label="Its address" error={own && !isAddress(own, { strict: false }) ? 'That is not an address.' : undefined}>{(p) => <input {...p} className="m" spellCheck={false} value={own} onChange={(e) => setOwn(e.target.value.trim())} placeholder="0x..." />}</Field></Fold>
    {error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button type="button" className="btn blue" disabled={!!busy || !isAddress(signer, { strict: false })} onClick={() => void go()}><Busy on={busy} busy="Confirm in your wallet">Make a new setup</Busy></button></div></Dialog>;
}
