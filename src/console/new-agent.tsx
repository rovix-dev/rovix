'use client';
import { useMemo, useState } from 'react';
import { getAddress, isAddress, type Address } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { parseUsd } from '@/lib/money';
import { amountsFor } from '@/lib/start';
import { linkCode } from '../../packages/sdk/src/protocol';
import { keep, same, type Fresh } from './connect-agent';
import { LEAST, SendHere, useFunds } from './funds';
import { LimitFields, START, limitError, onChain, parsePayees, type LimitForm } from './limits';
import { call, useAction, useRovix, type Agent } from './state';
import { Busy, Dialog, Field, Fold, Money, usd } from './ui';

/** `asked` is an agent that made its own key and sent its owner here to approve it. */
export function NewAgent({ asked, onClose }: { asked?: { address: Address; name: string } | null; onClose(): void }) {
  const { refresh, health } = useRovix(), { busy, error, run } = useAction(), { max, quick, hint, pay, step } = useFunds();
  const [name, setName] = useState(asked?.name ?? ''), [purpose, setPurpose] = useState(''), [share, setShare] = useState(''), [own, setOwn] = useState(''), [problem, setProblem] = useState('');
  const [f, setF] = useState<LimitForm>({ ...START, models: !!health.models }), key = useMemo(() => generatePrivateKey(), []);
  const has = asked?.address ?? own, signer = has || privateKeyToAccount(key).address, amount = share ? parseUsd(share) : 0n;
  // The limits follow the money until someone sets their own.
  const give = (v: string) => { const was = amountsFor(amount), now = amountsFor(parseUsd(v)); setShare(v); setProblem(''); setF((x) => { const y = { ...x }; for (const k of ['per', 'day', 'month', 'ai'] as const) if (x[k] === was[k]) y[k] = now[k]; return y; }); };

  const create = async () => {
    const why = !name.trim() ? 'Give the agent a name.' : amount === null ? 'Enter an amount in dollars.' : max !== undefined && amount > max ? `The most you can give it is ${usd(max)}.` : amount < LEAST ? 'Give it at least $1, so it can pay for something.' : limitError(f) || (f.categories?.length === 0 ? 'Choose at least one type of service, or allow all of them.' : '') || (own && !isAddress(own, { strict: false }) ? 'That is not an address.' : '');
    setProblem(why); if (why) return;
    const fresh: Fresh = { signer: getAddress(signer), key, name: name.trim(), purpose: purpose.trim(), categories: f.categories };
    // The setup opens from the Agents page once the agent exists, even if this form is gone by then.
    if (await run('go', async () => {
      if (!has) keep(fresh);
      await pay(amount!, { functionName: 'createAgent', args: [fresh.signer, onChain(f), amount!, f.only ? parsePayees(f.payees).ok : []] }, asked ? 'connect it' : 'create it');
      if (has) { await settle(fresh); await refresh(); }
    }, asked ? `${name.trim()} is connected` : `${name.trim()} is added`)) onClose();
  };

  if (max !== undefined && max < LEAST) return <Dialog title="Add USDC first" onClose={onClose}><p>An agent needs at least $1 to work with, and you have {max ? usd(max) : 'none'} yet. Send some to your account from any wallet or exchange, and you can carry on here.</p><SendHere /></Dialog>;
  return (
    <Dialog title={asked ? 'An agent wants to connect' : 'Add an agent'} onClose={onClose} wide>
      <form onSubmit={(e) => { e.preventDefault(); void create(); }}>
        {asked && <p>Your agent shows the code <b className="m">{linkCode(asked.address)}</b>. Go on only if it matches and you started this yourself.</p>}
        <Field label="Name">{(p) => <input {...p} maxLength={40} value={name} onChange={(e) => { setName(e.target.value); setProblem(''); }} placeholder="Research agent" />}</Field>
        <Money label="Money it can use" value={share} set={give} max={max} quick={quick} hint={hint(share ? amount : 0n)} />
        <p style={{ marginTop: 22 }}>It can never spend more than you give it. Up to <b>{usd(parseUsd(f.per) ?? 0n).replace(/\.00$/, '')}</b> a payment and <b>{usd(parseUsd(f.day) ?? 0n).replace(/\.00$/, '')}</b> a day.</p>
        <Fold title="Change its limits"><LimitFields f={f} set={setF} /><Field label="What it is for" hint="Optional. Only you see this.">{(p) => <input {...p} maxLength={140} value={purpose} onChange={(e) => setPurpose(e.target.value)} />}</Field>
          {!asked && <Field label="Its own address" hint="Only if your agent already has a key. Leave empty and we make one.">{(p) => <input {...p} className="m" spellCheck={false} value={own} onChange={(e) => setOwn(e.target.value.trim())} placeholder="0x..." />}</Field>}</Fold>
        {(problem || error) && <p className="err" role="alert">{problem || error}</p>}
        <div className="row end-row"><button className="btn blue" disabled={!!busy}><Busy on={busy && step} busy={step}>{asked ? 'Approve' : 'Create agent'}</Busy></button></div>
      </form>
    </Dialog>
  );
}

/** Give a new agent its name. The contract knows it only by number. */
export async function settle(f: Fresh): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      const { agents } = await call<{ agents: Agent[] }>('GET', '/agents'), a = agents.find((x) => same(x.signer, f.signer));
      if (!a) throw new Error('The agent was created and will appear here in a moment.');
      await call('PATCH', `/agents/${a.id}`, { name: f.name, purpose: f.purpose ?? '', categories: f.categories ?? null }); return;
    } catch (e) { if (i === 3) throw e; await new Promise((r) => setTimeout(r, 1200)); }
  }
}
