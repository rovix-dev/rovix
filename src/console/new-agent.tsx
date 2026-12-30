'use client';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { getAddress, isAddress, type Address } from 'viem';
import { RovixAccountAbi } from '@contracts/abi';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { parseUsd } from '@/lib/money';
import { amountsFor } from '@/lib/start';
import { linkCode } from '../../packages/sdk/src/protocol';
import { keep, midway, same, type Fresh } from './connect-agent';
import { LEAST, SendHere, useFunds } from './funds';
import { LimitFields, START, limitError, onChain, parsePayees, type LimitForm } from './limits';
import { explain } from './signing';
import { call, useAction, useRovix, type Agent } from './state';
import { Shares, Sure, budgetTx, parse, remember, said } from './stocks';
import { at, shares, useStockState } from './use-stocks';
import { Busy, Dialog, Field, Fold, Money, Skeleton, usd } from './ui';

/** `asked` is an agent that made its own key and sent its owner here to approve it. `app` is one that wants an agent to pay as. */
export function NewAgent({ asked, app, onMade, onClose }: { asked?: { address: Address; name: string } | null; app?: string; onMade?(a: Agent): void; onClose(): void }) {
  const { data, refresh, health, tx, say } = useRovix(), owner = data!.account.owner, { s, loading } = useStockState(), { busy, error, run } = useAction(), { max, quick, hint, pay, step } = useFunds();
  const [name, setName] = useState(asked?.name ?? app ?? ''), [purpose, setPurpose] = useState(''), [share, setShare] = useState(''), [own, setOwn] = useState(''), [problem, setProblem] = useState('');
  const [f, setF] = useState<LimitForm>({ ...START, models: !!health.models }), key = useMemo(() => generatePrivateKey(), []);
  const [from, setFrom] = useState<string>(), [sure, setSure] = useState(() => said(owner)), [asks] = useState(!sure), [stage, setStage] = useState('');
  // It can start on USDC or on a stock, whichever there is. The other can be given later.
  const usable = s?.holdings.filter((h) => h.price !== null) ?? [], h = from === 'usdc' ? undefined : usable.find((x) => x.token === from) ?? (from === undefined && max !== undefined && max < LEAST ? usable[0] : undefined), units = h && share ? parse(share) : 0n;
  const worthOf = (v: string, x = h) => (!v ? 0n : x ? ((u) => (u === null ? null : at(u, x.price)))(parse(v)) : parseUsd(v));
  // An app that connects by link has nowhere to keep a key, so Rovix makes and keeps that one.
  const [here, setHere] = useState(false), link = !asked && (!!app || !here), mine = asked?.address ?? (link ? '' : own), amount = worthOf(share);
  // The limits follow the money until someone sets their own.
  const give = (v: string) => { const was = amountsFor(amount), now = amountsFor(worthOf(v)); setShare(v); setProblem(''); setF((x) => { const y = { ...x }; for (const k of ['per', 'day', 'month', 'ai'] as const) if (x[k] === was[k]) y[k] = now[k]; return y; }); };

  const create = async () => {
    const why = !name.trim() ? 'Give the agent a name.' : amount === null ? (h ? 'Enter a number of shares.' : 'Enter an amount in dollars.') : h && units! > BigInt(h.units) ? `You hold ${shares(h.units)} ${h.symbol}.` : !h && max !== undefined && amount > max ? `The most you can give it is ${usd(max)}.` : amount < LEAST ? 'Give it at least $1, so it can pay for something.' : h && !sure ? 'Confirm that you may use stocks where you live.' : limitError(f) || (f.categories?.length === 0 ? 'Choose at least one type of service, or allow all of them.' : '') || (!link && own && !isAddress(own, { strict: false }) ? 'That is not an address.' : '');
    setProblem(why); if (why) return;
    let has: string = mine; if (link) try { has = (await call<{ address: string }>('POST', '/hosted-keys', {})).address; } catch (e) { return setProblem(explain(e)); }
    const fresh: Fresh = { signer: getAddress(has || privateKeyToAccount(key).address), key, name: name.trim(), purpose: purpose.trim(), categories: f.categories };
    if (h) return createWithStock(fresh, !!has);
    let made: Agent | undefined;
    // The setup opens from the Agents page once the agent exists, even if this form is gone by then.
    if (await run('go', async () => {
      if (!has) keep(fresh);
      await pay(amount!, { functionName: 'createAgent', args: [fresh.signer, onChain(f), amount!, f.only ? parsePayees(f.payees).ok : []] }, asked ? 'connect it' : 'create it');
      if (has) { made = await settle(fresh); await refresh(); }
    }, asked ? `${name.trim()} is connected` : `${name.trim()} is added`)) { onClose(); if (link && made) onMade?.(made); }
  };

  /** The agent first, then what it may use. If the second part is declined, the agent is there and can be given it later. */
  const createWithStock = async (fresh: Fresh, has: boolean) => {
    const id = fresh.signer.toLowerCase(), account = data!.account.address; let missed = '', made: Agent | undefined;
    if (await run('go', async () => {
      if (!has) keep(fresh); midway.add(id);
      try {
        setStage(`Confirm 1 of 2: ${asked ? 'connect it' : 'create it'}`); await tx({ address: account, abi: RovixAccountAbi, functionName: 'createAgent', args: [fresh.signer, onChain(f), 0n, f.only ? parsePayees(f.payees).ok : []] });
        const a = made = await settle(fresh);
        setStage(`Confirm 2 of 2: let it use ${h!.symbol}`); try { await tx(budgetTx(s!, account, a.number, h!.token, units!)); remember(owner); } catch (e) { missed = explain(e); }
      } finally { midway.delete(id); await refresh(); }
    })) { say(!missed, missed ? `${fresh.name} is added, but cannot use ${h!.symbol} yet. Open it and choose Stocks.` : `${fresh.name} can pay with ${h!.symbol}`); onClose(); if (link && made) onMade?.(made); }
  };

  const none = max !== undefined && max < LEAST && !usable.length;
  if (none && loading) return <Dialog title="Add an agent" onClose={onClose}><Skeleton rows={3} /></Dialog>;
  if (none && s) return <Dialog title="Add money first" onClose={onClose}><p>An agent needs a stock or some USDC to pay with. Add either one, then come back here.</p><div className="row end-row"><Link className="btn blue" href="/app/money?do=stock">Add a stock</Link><Link className="btn quiet" href="/app/money?do=add">Add USDC</Link></div></Dialog>;
  if (none) return <Dialog title="Add USDC first" onClose={onClose}><p>An agent needs at least $1 to work with, and you have {max ? usd(max) : 'none'} yet. Send some to your account from any wallet or exchange, and you can carry on here.</p><SendHere /></Dialog>;
  return (
    <Dialog title={asked ? 'An agent wants to connect' : app ? `An agent for ${app}` : 'Add an agent'} onClose={onClose} wide>
      <form onSubmit={(e) => { e.preventDefault(); void create(); }}>
        {asked && <p>Your agent shows the code <b className="m">{linkCode(asked.address)}</b>. Go on only if it matches and you started this yourself.</p>}
        {!asked && !app && <div className="seg" role="radiogroup" aria-label="Where it runs">{([[false, 'Claude or ChatGPT'], [true, 'Another app or code']] as const).map(([v, t]) => <button key={t} type="button" role="radio" aria-checked={here === v} onClick={() => { setHere(v); setProblem(''); }}>{t}</button>)}</div>}
        <Field label="Name">{(p) => <input {...p} maxLength={40} value={name} onChange={(e) => { setName(e.target.value); setProblem(''); }} placeholder="Research agent" />}</Field>
        {usable.length > 0 && <Field label="Pays with">{(p) => <select {...p} value={h?.token ?? 'usdc'} onChange={(e) => { give(''); setFrom(e.target.value); }}><option value="usdc">USDC</option>{usable.map((x) => <option key={x.token} value={x.token}>{x.name}</option>)}</select>}</Field>}
        {h ? <Shares label={`Shares of ${h.symbol} it can use`} value={share} set={give} max={BigInt(h.units)} price={h.price} hint={`You hold ${shares(h.units)}.`} /> : <Money label="Money it can use" value={share} set={give} max={max} quick={quick} hint={hint(share ? amount : 0n)} />}
        <p style={{ marginTop: 22 }}>It can never spend more than you give it.{!!amount && <> Up to <b>{usd(parseUsd(f.per) ?? 0n).replace(/\.00$/, '')}</b> a payment and <b>{usd(parseUsd(f.day) ?? 0n).replace(/\.00$/, '')}</b> a day.</>}</p>
        <Fold title="Change its limits"><LimitFields f={f} set={setF} /><Field label="What it is for" hint="Optional. Only you see this.">{(p) => <input {...p} maxLength={140} value={purpose} onChange={(e) => setPurpose(e.target.value)} />}</Field>
          {!link && !asked && <Field label="Its own address" hint="Only if your agent already has a key. Leave empty and we make one.">{(p) => <input {...p} className="m" spellCheck={false} value={own} onChange={(e) => setOwn(e.target.value.trim())} placeholder="0x..." />}</Field>}</Fold>
        {link && <p className="hint" style={{ marginTop: 14 }}>Rovix keeps this agent&rsquo;s key, encrypted. <Link href="/docs/security#hosted">What that means</Link></p>}
        {h && asks && <Sure on={sure} set={setSure} />}
        {(problem || error) && <p className="err" role="alert">{problem || error}</p>}
        <div className="row end-row"><button className="btn blue" disabled={!!busy}><Busy on={busy && (h ? stage : step)} busy={h ? stage : step}>{asked ? 'Approve' : 'Create agent'}</Busy></button></div>
      </form>
    </Dialog>
  );
}

/** Give a new agent its name. The contract knows it only by number. */
export async function settle(f: Fresh): Promise<Agent> {
  for (let i = 0; ; i++) {
    try {
      const { agents } = await call<{ agents: Agent[] }>('GET', '/agents'), a = agents.find((x) => same(x.signer, f.signer));
      if (!a) throw new Error('The agent was created and will appear here in a moment.');
      await call('PATCH', `/agents/${a.id}`, { name: f.name, purpose: f.purpose ?? '', categories: f.categories ?? null }); return a;
    } catch (e) { if (i === 3) throw e; await new Promise((r) => setTimeout(r, 1200)); }
  }
}
