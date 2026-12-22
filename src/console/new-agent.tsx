'use client';
import { useMemo, useState } from 'react';
import { getAddress, isAddress, type Address } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { RovixAccountAbi } from '@contracts/abi';
import { parseUsd } from '@/lib/money';
import { linkCode } from '../../packages/sdk/src/protocol';
import { ConnectAgent, drop, keep, type Fresh } from './connect-agent';
import { LimitFields, limitError, parsePayees, type LimitForm } from './limits';
import { call, useAction, useRovix, type Agent } from './state';
import { Busy, Dialog, Field, Fold, Money, usd } from './ui';

/** `asked` is an agent that made its own key and sent its owner here to approve it. */
export function NewAgent({ asked, onClose }: { asked?: { address: Address; name: string } | null; onClose(): void }) {
  const { data, tx, refresh } = useRovix(), { busy, error, run } = useAction(), free = BigInt(data!.totals.free);
  const [name, setName] = useState(asked?.name ?? ''), [purpose, setPurpose] = useState(''), [share, setShare] = useState(''), [own, setOwn] = useState(''), [problem, setProblem] = useState(''), [made, setMade] = useState<{ a: Agent; fresh: Fresh } | null>(null);
  const [f, setF] = useState<LimitForm>({ per: '5', day: '25', month: '250', only: false, payees: '', categories: null }), key = useMemo(() => generatePrivateKey(), []);
  const has = asked?.address ?? own, signer = has || privateKeyToAccount(key).address, amount = share ? parseUsd(share) : 0n;
  if (made) return <ConnectAgent a={data!.agents.find((x) => x.id === made.a.id) ?? made.a} fresh={made.fresh} onClose={onClose} />;

  const create = async () => {
    const why = !name.trim() ? 'Give the agent a name.' : amount === null || amount > free ? `Give it between $0 and ${usd(free)}.` : limitError(f) || (f.categories?.length === 0 ? 'Choose at least one type of service, or allow all of them.' : '') || (own && !isAddress(own, { strict: false }) ? 'That is not an address.' : '');
    setProblem(why); if (why) return;
    const fresh: Fresh = { signer: getAddress(signer), key, name: name.trim(), purpose: purpose.trim(), categories: f.categories };
    const ok = await run('Confirm in your wallet', async () => {
      if (!has) keep(fresh);
      await tx({ address: data!.account.address, abi: RovixAccountAbi, functionName: 'createAgent', args: [fresh.signer, { perPayment: parseUsd(f.per)!, daily: parseUsd(f.day)!, monthly: parseUsd(f.month)!, approvedPayeesOnly: f.only }, amount!, f.only ? parsePayees(f.payees).ok : []] });
      const a = await settle(fresh); await refresh(); if (!has) setMade({ a, fresh });
    }, asked ? `${name.trim()} is connected` : `${name.trim()} is ready to spend`);
    if (ok && has) onClose(); else if (!ok && !has) { const { agents } = await call<{ agents: Agent[] }>('GET', '/agents').catch(() => ({ agents: [] as Agent[] })); if (!agents.some((x) => x.signer === fresh.signer)) drop(); }
  };

  return (
    <Dialog title={asked ? 'An agent wants to connect' : 'Add an agent'} onClose={onClose} wide>
      <form onSubmit={(e) => { e.preventDefault(); void create(); }}>
        {asked && <p>Your agent shows the code <b className="m">{linkCode(asked.address)}</b>. Go on only if it matches and you started this yourself.</p>}
        <Field label="Name">{(p) => <input {...p} maxLength={40} value={name} onChange={(e) => { setName(e.target.value); setProblem(''); }} placeholder="Research agent" />}</Field>
        <Money label="Money it can use" value={share} set={setShare} max={free} hint={free === 0n ? 'Your account is empty. Add USDC any time and give it some then.' : 'Take it back whenever you like.'} />
        <p style={{ marginTop: 22 }}>Up to <b>${f.per}</b> a payment and <b>${f.day}</b> a day.</p>
        <Fold title="Change its limits"><LimitFields f={f} set={setF} /><Field label="What it is for" hint="Optional. Only you see this.">{(p) => <input {...p} maxLength={140} value={purpose} onChange={(e) => setPurpose(e.target.value)} />}</Field>
          {!asked && <Field label="Its own address" hint="Only if your agent already has a key. Leave empty and we make one.">{(p) => <input {...p} className="m" spellCheck={false} value={own} onChange={(e) => setOwn(e.target.value.trim())} placeholder="0x..." />}</Field>}</Fold>
        {(problem || error) && <p className="err" role="alert">{problem || error}</p>}
        <div className="row end-row"><button className="btn blue" disabled={!!busy}><Busy on={busy} busy="Confirm in your wallet">{asked ? 'Approve' : 'Create agent'}</Busy></button></div>
      </form>
    </Dialog>
  );
}

/** Give a new agent its name. The contract knows it only by number. */
export async function settle(f: Fresh): Promise<Agent> {
  const { agents } = await call<{ agents: Agent[] }>('GET', '/agents'), a = agents.find((x) => x.signer.toLowerCase() === f.signer.toLowerCase());
  if (!a) throw new Error('The agent was created and will appear here in a moment.');
  await call('PATCH', `/agents/${a.id}`, { name: f.name, purpose: f.purpose ?? '', categories: f.categories ?? null });
  return { ...a, name: f.name };
}
