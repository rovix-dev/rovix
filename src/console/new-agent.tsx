'use client';
import { useMemo, useState } from 'react';
import { getAddress, isAddress, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { RovixAccountAbi } from '@contracts/abi';
import { parseUsd } from '@/lib/money';
import { call, useAction, useRovix, type Agent } from './state';
import { LimitFields, limitError, parsePayees, type LimitForm } from './limits';
import { Busy, Copy, Dialog, Field, Money, usd } from './ui';

export function envBlock(account: string, id: string, key: string) { return `ROVIX_ACCOUNT=${account}\nROVIX_AGENT_ID=${id}\nROVIX_AGENT_KEY=${key}\nROVIX_API_URL=${typeof location === 'undefined' ? '' : location.origin}`; }

export function NewAgent({ onClose, onDone }: { onClose(): void; onDone(id: string): void }) {
  const { data, tx, refresh } = useRovix(), { busy, error, run } = useAction(), free = BigInt(data!.totals.free);
  const [step, setStep] = useState(0), [name, setName] = useState(''), [purpose, setPurpose] = useState(''), [f, setF] = useState<LimitForm>({ per: '5', day: '25', month: '250', only: false, payees: '', categories: null });
  const [share, setShare] = useState(''), [own, setOwn] = useState(false), [address, setAddress] = useState(''), [saved, setSaved] = useState(false), [problem, setProblem] = useState('');
  const key = useMemo<Hex>(() => generatePrivateKey(), []), signer = own ? address : privateKeyToAccount(key).address;
  const number = String(Math.max(0, ...data!.agents.map((a) => Number(a.number))) + 1), amount = share ? parseUsd(share) : 0n;

  const next = () => {
    if (step === 0 && !name.trim()) return setProblem('Give the agent a name.');
    if (step === 1) { const e = limitError(f); if (e) return setProblem(e); if (f.categories?.length === 0) return setProblem('Choose at least one type of service, or allow all of them.'); }
    if (step === 1 && (amount === null || amount > free)) return setProblem(`Set aside between $0 and ${usd(free)}.`);
    setProblem(''); setStep(step + 1);
  };
  const create = () => run('Confirm in your wallet', async () => {
    await tx({ address: data!.account.address, abi: RovixAccountAbi, functionName: 'createAgent', args: [getAddress(signer), { perPayment: parseUsd(f.per)!, daily: parseUsd(f.day)!, monthly: parseUsd(f.month)!, approvedPayeesOnly: f.only }, amount!, f.only ? parsePayees(f.payees).ok : []] });
    const { agents } = await call<{ agents: Agent[] }>('GET', '/agents'), a = agents.find((x) => x.signer.toLowerCase() === signer.toLowerCase());
    if (!a) throw new Error('The agent was created and will appear here in a moment.');
    await call('PATCH', `/agents/${a.id}`, { name: name.trim(), purpose: purpose.trim(), categories: f.categories }); await refresh(); onDone(a.id);
  }, `${name.trim()} is ready to spend`);

  return (
    <Dialog title={['Add an agent', 'Set its limits', 'Give it a key'][step]} onClose={onClose} wide>
      <form onSubmit={(e) => { e.preventDefault(); if (step < 2) next(); else void create(); }}>
        {step === 0 && <><Field label="Name">{(p) => <input {...p} autoFocus maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder="Research agent" />}</Field><Field label="What it is for" hint="Optional. Only you see this.">{(p) => <input {...p} maxLength={140} value={purpose} onChange={(e) => setPurpose(e.target.value)} />}</Field></>}
        {step === 1 && <><LimitFields f={f} set={setF} /><Money label="Set aside for this agent" value={share} set={setShare} max={free} hint={free === 0n ? 'Your account has no free money yet. You can add it later.' : 'It can never spend more than this, whatever its limits.'} /></>}
        {step === 2 && <>
          <div className="seg" role="radiogroup" aria-label="Where the key comes from">{[[false, 'Make a key here'], [true, 'My agent has a key']].map(([v, t]) => <button key={String(v)} type="button" role="radio" aria-checked={own === v} onClick={() => { setOwn(v as boolean); setProblem(''); }}>{t as string}</button>)}</div>
          {own ? <Field label="The agent's address" hint="The public address of the key it already holds." error={address && !isAddress(address, { strict: false }) ? 'That is not an address.' : undefined}>{(p) => <input {...p} className="m" spellCheck={false} value={address} onChange={(e) => setAddress(e.target.value.trim())} placeholder="0x..." />}</Field>
            : <><p>Save this now. Your browser just made it, Rovix never receives it, and it will not be shown again.</p><pre className="code" tabIndex={0} aria-label="Agent settings">{envBlock(data!.account.address, number, key)}</pre><div className="row"><Copy text={envBlock(data!.account.address, number, key)} label="Copy all four lines" /></div><label className="check"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /><span>I have saved the key</span></label></>}
        </>}
        {(problem || error) && <p className="err" role="alert">{problem || error}</p>}
        <div className="row end-row">{step > 0 && <button type="button" className="btn quiet" onClick={() => { setProblem(''); setStep(step - 1); }} disabled={!!busy}>Back</button>}
          <button className="btn blue" disabled={!!busy || (step === 2 && (own ? !isAddress(address as Address, { strict: false }) : !saved))}>{step < 2 ? 'Next' : <Busy on={busy} busy="Confirm in your wallet">Create agent</Busy>}</button></div>
      </form>
    </Dialog>
  );
}
