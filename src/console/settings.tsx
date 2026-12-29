'use client';
import Link from 'next/link';
import { useState } from 'react';
import { getAddress, isAddress } from 'viem';
import { RovixAccountAbi } from '@contracts/abi';
import { STANDARD } from '@/lib/token';
import { call, useAction, useLoad, useRovix } from './state';
import { AppsRow } from './apps';
import { Addr, Busy, Copy, Dialog, Field, Skeleton, usd, when } from './ui';

const ACTIONS: Record<string, string> = { signed_in: 'Signed in', agent_updated: 'Agent details changed', agent_held: 'Agent paused', agent_hold_lifted: 'Agent resumed', provider_saved: 'Seller profile saved', api_key_created: 'API key created', api_key_revoked: 'API key revoked', ai_key_created: 'AI key made', app_connected: 'App connected', app_disconnected: 'App disconnected', identity_registered: 'Agent made public' };
export function Settings() {
  const { data, signOut, tx, health } = useRovix(), [more, setMore] = useState(false), { busy, run } = useAction(), a = data!.account;
  return (
    <>
      <div className="head"><h1 className="d d2">Settings</h1></div>
      <table className="rows acts" style={{ marginTop: 20 }}><tbody>
        <tr><th scope="row">Signed in as</th><td><Addr value={a.owner} /></td><td><button type="button" className="btn small quiet" onClick={() => run('Signing out', signOut)}>Sign out</button></td></tr>
        <tr><th scope="row">All agents</th><td>{a.frozen ? 'Stopped. None of them can spend.' : 'Can spend within their limits.'}</td><td><button type="button" className={`btn small ${a.frozen ? 'blue' : 'quiet'}`} disabled={!!busy} onClick={() => run('Confirm in your wallet', () => tx({ address: a.address, abi: RovixAccountAbi, functionName: 'setFrozen', args: [!a.frozen] }), a.frozen ? 'Your agents can spend again' : 'All agents are stopped')}><Busy on={busy} busy="Confirm in your wallet">{a.frozen ? 'Let them spend' : 'Stop them all'}</Busy></button></td></tr>
        <AppsRow />
        <tr><th scope="row">Selling</th><td>Charge other people&rsquo;s agents for a service you run.</td><td><Link className="btn small quiet" href="/app/selling">Open</Link></td></tr>
        {health.admin && <tr><th scope="row">Running Rovix</th><td>Pause payments, server keys and earnings.</td><td><Link className="btn small quiet" href="/app/admin">Open</Link></td></tr>}
        <tr><th scope="row">Fee</th><td>{(data!.feeBps / 100).toFixed(2)}% of each payment{data!.modelFeeBps !== null && `, and ${data!.modelFeeBps / 100}% on top of AI model prices`}</td><td /></tr>
        {data!.holding && <tr><th scope="row">$ROVIX</th><td>{data!.holding.next ? `Your fee drops to ${(data!.holding.next.bps / 100).toFixed(2)}% around ${when(data!.holding.next.at)}, if you still hold enough.` : data!.feeBps < STANDARD.bps ? `The ${data!.holding.held.toLocaleString('en-US')} you hold lower your fees.` : 'Hold it in this wallet for a day and your fees go down.'}</td><td><Link className="btn small quiet" href="/token">Levels</Link></td></tr>}
      </tbody></table>
      <details className="fold" style={{ marginTop: 56 }} onToggle={(e) => setMore((e.target as HTMLDetailsElement).open || more)}><summary>Advanced</summary><div>{more && <Advanced />}</div></details>
    </>
  );
}

/** For when something needs looking into. Nobody has to open this to use Rovix. */
function Advanced() {
  const { data, signOut } = useRovix(), log = useLoad<{ events: any[] }>('/audit'), rec = useLoad<any>('/account/reconciliation'), [owner, setOwner] = useState(false), { run } = useAction(), a = data!.account;
  return <>
    <table className="rows acts"><tbody>
      <tr><th scope="row">Account address</th><td><Addr value={a.address} /></td><td><Copy text={a.address} /></td></tr>
      <tr><th scope="row">Owner</th><td>Hand this account to another wallet.</td><td><button type="button" className="btn small quiet" onClick={() => setOwner(true)}>Change owner</button></td></tr>
      <tr><th scope="row">Other devices</th><td>End every session, this one too.</td><td><button type="button" className="btn small quiet" onClick={() => run('Signing out', async () => { await call('POST', '/sessions/end-all'); await signOut(); })}>Sign out everywhere</button></td></tr>
    </tbody></table>
    <h2 className="d d3" style={{ margin: '40px 0 8px' }}>Recent changes</h2>
    {!log.data ? <Skeleton rows={3} /> : <table className="rows"><tbody>{log.data.events.slice(0, 8).map((e, i) => <tr key={i}><th scope="row">{ACTIONS[e.action] ?? e.action}</th><td className="hint" style={{ textAlign: 'right', whiteSpace: 'nowrap', paddingRight: 0 }}>{when(e.createdAt)}</td></tr>)}</tbody></table>}
    {rec.data?.checks && <><h2 className="d d3" style={{ margin: '40px 0 8px' }}>Our records and Base</h2><p>{rec.data.ok ? 'They match.' : 'They do not match, so payments are on hold.'} Last checked {when(rec.data.at)}.</p><table className="rows"><thead><tr><th scope="col">Balance</th><th scope="col" className="num">Ours</th><th scope="col" className="num">Base</th></tr></thead><tbody>{rec.data.checks.map((c: any) => <tr key={c.name}><th scope="row">{c.name}</th><td className="num">{usd(c.ledger)}</td><td className="num">{usd(c.chain)}</td></tr>)}</tbody></table></>}
    {owner && <NewOwner onClose={() => setOwner(false)} />}
  </>;
}
function NewOwner({ onClose }: { onClose(): void }) {
  const { data, tx } = useRovix(), { busy, error, run } = useAction(), [to, set] = useState(''), ok = isAddress(to, { strict: false });
  return <Dialog title="Change owner" onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run('Confirm in your wallet', () => tx({ address: data!.account.address, abi: RovixAccountAbi, functionName: 'transferOwnership', args: [getAddress(to)] }), 'Offered. The new wallet has to accept')) onClose(); }}>
    <p>The new wallet takes full control once it calls <code>acceptOwnership</code> on the account contract. Until then nothing changes, and you can offer it to someone else. Your sessions and API keys end when it accepts.</p><Field label="New owner's address" error={to && !ok ? 'That is not an address.' : undefined}>{(p) => <input {...p} className="m" spellCheck={false} value={to} onChange={(e) => set(e.target.value.trim())} placeholder="0x..." />}</Field>{error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn stop" disabled={!!busy || !ok}><Busy on={busy} busy="Confirm in your wallet">Offer ownership</Busy></button></div></form></Dialog>;
}
