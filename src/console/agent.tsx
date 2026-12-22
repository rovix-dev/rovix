'use client';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { encodeFunctionData, getAddress, isAddress, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { RovixAccountAbi } from '@contracts/abi';
import { formatCents, formatUsd, parseUsd } from '@/lib/money';
import type { Category } from '@/lib/policy';
import { call, useAction, useRovix, type Agent } from './state';
import { LimitFields, limitError, parsePayees, type LimitForm } from './limits';
import { envBlock } from './new-agent';
import { PaymentTable } from './payments';
import { Addr, Busy, Copy, Dialog, Empty, Field, Fold, Gauge, Money, Tag, usd } from './ui';

const plain = (v: string) => formatUsd(v, { symbol: false }).replace(/,/g, '').replace(/\.00$/, '');
const formOf = (a: Agent): LimitForm => ({ per: plain(a.limits.perPayment), day: plain(a.limits.daily), month: plain(a.limits.monthly), only: a.limits.approvedPayeesOnly, payees: a.payees.join('\n'), categories: a.categories as Category[] | null });

export function AgentPage({ id }: { id: string }) {
  const { data, tx, refresh } = useRovix(), a = data!.agents.find((x) => x.id === id), { busy, error, run } = useAction();
  const [f, setF] = useState<LimitForm | null>(null), [open, setOpen] = useState<'share' | 'key' | 'close' | 'name' | 'move' | null>(null);
  const start = useMemo(() => (a ? formOf(a) : null), [a && JSON.stringify([a.limits, a.payees, a.categories])]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setF(start); }, [start]);
  if (!a) return <Empty title="No agent here"><p>This link does not match one of your agents.</p><Link className="btn quiet" href="/app/agents">All agents</Link></Empty>;
  if (!f || !start) return null;

  const acct = { address: data!.account.address, abi: RovixAccountAbi }, idn = BigInt(a.number), closed = a.status === 'disabled';
  const dirty = JSON.stringify(f) !== JSON.stringify(start), bad = dirty ? limitError(f) || (f.categories?.length === 0 ? 'Choose at least one type of service, or allow all of them.' : '') : '';
  const save = () => run('Confirm in your wallet', async () => {
    const enc = (functionName: any, args: any) => encodeFunctionData({ abi: RovixAccountAbi, functionName, args }), calls: Hex[] = [];
    if (f.per !== start.per || f.day !== start.day || f.month !== start.month || f.only !== start.only) calls.push(enc('setLimits', [idn, { perPayment: parseUsd(f.per)!, daily: parseUsd(f.day)!, monthly: parseUsd(f.month)!, approvedPayeesOnly: f.only }]));
    const want = parsePayees(f.payees).ok, add = want.filter((x) => !a.payees.includes(x)), gone = a.payees.filter((x) => !want.includes(x));
    if (add.length) calls.push(enc('setPayees', [idn, add, true])); if (gone.length) calls.push(enc('setPayees', [idn, gone, false]));
    if (JSON.stringify(f.categories) !== JSON.stringify(start.categories)) await call('PATCH', `/agents/${a.id}`, { categories: f.categories });
    if (calls.length) await tx({ ...acct, functionName: 'multicall', args: [calls] }); else await refresh();
  }, 'Limits updated');
  const status = (functionName: string, done: string) => run('Confirm in your wallet', () => tx({ ...acct, functionName, args: [idn] }), done);
  const hold = (held: boolean) => run('Working', async () => { await call('PATCH', `/agents/${a.id}`, { held }); await refresh(); }, held ? `${a.name} is on hold` : `${a.name} can spend again`);
  const day = Number(a.limits.daily);

  return (
    <>
      <p><Link className="link" href="/app/agents">All agents</Link></p>
      <header className="agent-top">
        <Gauge left={Number(a.available) + Number(a.credits)} whole={Math.max(Number(a.allocated) + Number(a.credits), 1)} used={day ? Number(a.spentToday) / day : 0} off={a.status !== 'active'} />
        <div><h1 className="d d2">{a.name}</h1>{a.purpose && <p className="lede">{a.purpose}</p>}<p className="row" style={{ marginTop: 12 }}><Tag s={a.status} /><span className="m">Agent {a.number}</span></p></div>
        <dl className="reads"><div><dt>Can spend</dt><dd>{formatCents(BigInt(a.available) + BigInt(a.credits))}</dd></div><div><dt>Today</dt><dd>{formatCents(a.spentToday)}</dd></div><div><dt>In total</dt><dd>{formatCents(a.spentTotal)}</dd></div></dl>
      </header>
      {closed ? <p className="lede">This agent is closed. Its remaining money went back to your account on the day you closed it.</p> : <>
        <section aria-labelledby="lim" className="block"><div className="head"><h2 id="lim" className="d d3">Limits</h2></div>
          <LimitFields f={f} set={setF} />
          {(bad || error) && <p className="err" role="alert">{bad || error}</p>}
          {dirty && <div className="row savebar on"><button type="button" className="btn blue" disabled={!dirty || !!bad || !!busy} onClick={save}><Busy on={busy} busy="Confirm in your wallet">Save limits</Busy></button><button type="button" className="btn quiet" onClick={() => setF(start)} disabled={!!busy}>Undo changes</button></div>}
        </section>
        <section className="block" aria-labelledby="man"><div className="head"><h2 id="man" className="d d3">Money and control</h2></div>
          <table className="rows acts"><tbody>
            <tr><th scope="row">Money set aside</th><td>{formatCents(a.allocated)}{a.reserved !== '0' && `, with ${usd(a.reserved)} held for payments`}</td><td><div className="row"><button type="button" className="btn small quiet" onClick={() => setOpen('share')}>Change</button>{data!.agents.filter((x) => x.status !== 'disabled').length > 1 && <button type="button" className="btn small quiet" onClick={() => setOpen('move')}>Move to another agent</button>}</div></td></tr>
            <tr><th scope="row">Hold</th><td>Rovix stops approving payments at once. No transaction.</td><td><button type="button" className={`btn small ${a.status === 'held' ? 'blue' : 'quiet'}`} disabled={!!busy || a.status === 'suspended'} onClick={() => hold(a.status !== 'held')}>{a.status === 'held' ? 'Lift hold' : 'Hold'}</button></td></tr>
          </tbody></table>
          <Fold title="Suspend, replace key, rename or close"><table className="rows acts"><tbody>
            <tr><th scope="row">Name and purpose</th><td>Only you see these.</td><td><button type="button" className="btn small quiet" onClick={() => setOpen('name')}>Edit</button></td></tr>
            <tr><th scope="row">Public address</th><td><Addr value={a.signer} /></td><td><Copy text={a.signer} /></td></tr>
            <tr><th scope="row">Suspend</th><td>The contract itself refuses this agent until you resume it.</td><td><button type="button" className={`btn small ${a.status === 'suspended' ? 'blue' : 'quiet'}`} disabled={!!busy} onClick={() => (a.status === 'suspended' ? status('resumeAgent', `${a.name} can spend again`) : status('suspendAgent', `${a.name} is suspended`))}>{a.status === 'suspended' ? 'Resume' : 'Suspend'}</button></td></tr>
            <tr><th scope="row">Replace key</th><td>Use this if the key may have leaked.</td><td><button type="button" className="btn small quiet" onClick={() => setOpen('key')}>Replace key</button></td></tr>
            <tr><th scope="row">Close agent</th><td>Permanent. Its money returns to your account.</td><td><button type="button" className="btn small quiet" onClick={() => setOpen('close')}>Close agent</button></td></tr>
          </tbody></table></Fold>
        </section></>}
      <section className="block" aria-labelledby="pays"><div className="head"><h2 id="pays" className="d d3">Payments</h2></div><PaymentTable agent={a.id} limit={6} /><p style={{ marginTop: 18 }}><Link className="link" href="/app/payments">All payments</Link></p></section>

      {open === 'share' && <ShareDialog a={a} onClose={() => setOpen(null)} />}
      {open === 'move' && <MoveDialog a={a} onClose={() => setOpen(null)} />}
      {open === 'name' && <NameDialog a={a} onClose={() => setOpen(null)} />}
      {open === 'key' && <KeyDialog a={a} onClose={() => setOpen(null)} />}
      {open === 'close' && <Dialog title={`Close ${a.name}?`} onClose={() => setOpen(null)}><p>It stops for good and cannot be reopened. {usd(a.allocated)} returns to your account.{a.credits !== '0' && ` Its ${usd(a.credits)} in credits stay with its key until you take them back under Credits.`}</p>{error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button type="button" className="btn stop" disabled={!!busy} onClick={async () => { if (await status('disableAgent', `${a.name} is closed`)) setOpen(null); }}><Busy on={busy} busy="Confirm in your wallet">Close agent</Busy></button></div></Dialog>}
    </>
  );
}

function ShareDialog({ a, onClose }: { a: Agent; onClose(): void }) {
  const { data, tx } = useRovix(), { busy, error, run } = useAction(), [v, set] = useState(plain(a.allocated)), max = BigInt(data!.totals.free) + BigInt(a.allocated), n = parseUsd(v);
  return <Dialog title={`Money for ${a.name}`} onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run('Confirm in your wallet', () => tx({ address: data!.account.address, abi: RovixAccountAbi, functionName: 'setAllocation', args: [BigInt(a.number), n!] }), 'Money set aside')) onClose(); }}>
    <Money label="Set aside in total" value={v} set={set} max={max} hint="Lower it to free money up. A payment already in progress may fail if you go below it." />{error && <p className="err" role="alert">{error}</p>}
    <div className="row end-row"><button className="btn blue" disabled={!!busy || n === null || n > max || n === BigInt(a.allocated)}><Busy on={busy} busy="Confirm in your wallet">Set aside {n !== null ? usd(n) : ''}</Busy></button></div></form></Dialog>;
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
function KeyDialog({ a, onClose }: { a: Agent; onClose(): void }) {
  const { data, tx } = useRovix(), { busy, error, run } = useAction(), key = useMemo(() => generatePrivateKey(), []), [own, setOwn] = useState(''), [saved, setSaved] = useState(false), signer = own || privateKeyToAccount(key).address, block = envBlock(data!.account.address, a.number, key);
  return <Dialog title={`New key for ${a.name}`} onClose={onClose} wide><p>Save the new settings before you confirm. The old key stops working as soon as the transaction is confirmed.</p>{a.credits !== '0' && <p style={{ marginTop: 10 }}>Its {usd(a.credits)} in credits stay tied to the old key. Take them back under Credits first if that key has leaked.</p>}
    <pre className="code" tabIndex={0} aria-label="Agent settings">{block}</pre><div className="row"><Copy text={block} label="Copy all four lines" /></div>
    <Field label="Or use an address your agent already has" hint="Leave empty to use the key above." error={own && !isAddress(own, { strict: false }) ? 'That is not an address.' : undefined}>{(p) => <input {...p} className="m" spellCheck={false} value={own} onChange={(e) => setOwn(e.target.value.trim())} placeholder="0x..." />}</Field>
    <label className="check"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /><span>I have saved what I need</span></label>{error && <p className="err" role="alert">{error}</p>}
    <div className="row end-row"><button type="button" className="btn blue" disabled={!!busy || !saved || !isAddress(signer, { strict: false })} onClick={async () => { if (await run('Confirm in your wallet', () => tx({ address: data!.account.address, abi: RovixAccountAbi, functionName: 'changeSigner', args: [BigInt(a.number), getAddress(signer)] }), 'Key replaced')) onClose(); }}><Busy on={busy} busy="Confirm in your wallet">Replace key</Busy></button></div></Dialog>;
}
