'use client';
import { useState } from 'react';
import { getAddress, isAddress } from 'viem';
import { RovixAccountAbi } from '@contracts/abi';
import { call, useAction, useLoad, useRovix } from './state';
import { NETWORK } from './wallet';
import { Addr, Busy, Copy, Dialog, Field, Skeleton, usd, when } from './ui';

const ACTIONS: Record<string, string> = { signed_in: 'Signed in', agent_updated: 'Agent details changed', agent_held: 'Agent put on hold', agent_hold_lifted: 'Hold lifted', provider_saved: 'Provider profile saved', api_key_created: 'API key created', api_key_revoked: 'API key revoked' };
export function Settings() {
  const { data, me, wallet, health, signOut, tx, wallets, connect } = useRovix(), keys = useLoad<{ keys: any[] }>('/api-keys'), log = useLoad<{ events: any[] }>('/audit'), rec = useLoad<any>('/account/reconciliation'), [open, setOpen] = useState<'key' | 'owner' | null>(null), { busy, run } = useAction(), a = data!.account;
  return (
    <>
      <div className="head"><h1 className="d d2">Settings</h1><button type="button" className="btn small quiet" onClick={() => run('Signing out', signOut)}>Sign out</button></div>
      <section className="block" aria-labelledby="acc"><h2 id="acc" className="d d3">Account</h2><div className="scroll" tabIndex={0}><table className="rows acts"><tbody>
        <tr><th scope="row">Owner</th><td><Addr value={a.owner} /></td><td><button type="button" className="btn small quiet" onClick={() => setOpen('owner')}>Change owner</button></td></tr>
        <tr><th scope="row">Wallet here</th><td>{wallet ? <Addr value={wallet} /> : 'Not connected'}</td><td>{!wallet && <div className="row">{wallets.map((w) => <button key={w.id} type="button" className="btn small quiet" onClick={() => run('Connecting', () => connect(w))}>Connect {w.name}</button>)}</div>}</td></tr>
        <tr><th scope="row">Account contract</th><td><Addr value={a.address} /></td><td><Copy text={a.address} /></td></tr>
        <tr><th scope="row">Network</th><td>{health.network.name}</td><td /></tr>
        <tr><th scope="row">Payment fee</th><td>{(data!.feeBps / 100).toFixed(2)}%</td><td /></tr>
        <tr><th scope="row">All agents</th><td>{a.frozen ? 'Frozen. Nothing can be spent from the account.' : 'Free to spend within their limits.'}</td><td><button type="button" className={`btn small ${a.frozen ? 'blue' : 'stop'}`} disabled={!!busy} onClick={() => run('Confirm in your wallet', () => tx({ address: a.address, abi: RovixAccountAbi, functionName: 'setFrozen', args: [!a.frozen] }), a.frozen ? 'Account unfrozen' : 'Account frozen')}><Busy on={busy} busy="Confirm in your wallet">{a.frozen ? 'Unfreeze account' : 'Freeze account'}</Busy></button></td></tr>
      </tbody></table></div></section>
      <section className="block" aria-labelledby="keys"><div className="head"><h2 id="keys" className="d d3">API keys</h2><button type="button" className="btn small blue" onClick={() => setOpen('key')}>Create a key</button></div>
        {!keys.data ? <Skeleton rows={2} /> : !keys.data.keys.length ? <p className="lede">For your own servers. Agents do not need one: they sign with their own key.</p> : <div className="scroll" tabIndex={0}><table className="rows acts"><tbody>{keys.data.keys.map((k) => <tr key={k.id}><th scope="row">{k.name}</th><td>Ends in <span className="m">{k.hint}</span>, can {k.scopes.map((s: string) => (s === 'read' ? 'read your account' : 'act as your provider')).join(' and ')}. Last used: {when(k.lastUsedAt)}</td><td><button type="button" className="btn small stop" onClick={() => run('Revoking', async () => { await call('DELETE', `/api-keys/${k.id}`); keys.reload(); }, 'Key revoked')}>Revoke</button></td></tr>)}</tbody></table></div>}</section>
      <section className="block" aria-labelledby="books"><h2 id="books" className="d d3" style={{ marginBottom: 10 }}>Books against the chain</h2>
        {!rec.data ? <Skeleton rows={3} /> : rec.data.ok === null ? <p className="lede">The first comparison runs within a minute.</p> : <><p>{rec.data.ok ? 'Everything matched' : 'Something did not match, so payments are on hold'} at block {rec.data.block}, {when(rec.data.at)}.</p><div className="scroll" tabIndex={0}><table className="rows"><thead><tr><th scope="col">Balance</th><th scope="col" className="num">Ledger</th><th scope="col" className="num">Chain</th></tr></thead><tbody>{rec.data.checks.map((c: any) => <tr key={c.name}><th scope="row">{c.name}</th><td className="num">{usd(c.ledger)}</td><td className="num">{usd(c.chain)}</td></tr>)}</tbody></table></div></>}</section>
      <section className="block" aria-labelledby="act"><div className="head"><h2 id="act" className="d d3">Recent changes</h2><button type="button" className="btn small quiet" onClick={() => run('Signing out', async () => { await call('POST', '/sessions/end-all'); await signOut(); })}>Sign out everywhere</button></div>
        {!log.data ? <Skeleton rows={3} /> : <table className="rows"><tbody>{log.data.events.slice(0, 12).map((e, i) => <tr key={i}><th scope="row">{ACTIONS[e.action] ?? e.action}</th><td className="num">{when(e.createdAt)}</td></tr>)}</tbody></table>}</section>
      {open === 'key' && <NewKey onClose={() => { setOpen(null); keys.reload(); }} />}{open === 'owner' && <NewOwner onClose={() => setOpen(null)} />}
      <p className="hint" style={{ marginTop: 26 }}>Signed in as {me?.wallet}. {NETWORK.testnet && 'This is a test network. Nothing here has real value.'}</p>
    </>
  );
}
function NewKey({ onClose }: { onClose(): void }) {
  const { busy, error, run } = useAction(), [name, setName] = useState(''), [read, setRead] = useState(true), [prov, setProv] = useState(false), [secret, setSecret] = useState('');
  if (secret) return <Dialog title="Copy your key now" onClose={onClose}><p>It is not stored anywhere you can read it again. Keep it on a server, never in a web page or app.</p><pre className="code" tabIndex={0} aria-label="API key">{secret}</pre><div className="row end-row"><Copy text={secret} label="Copy key" /><button type="button" className="btn blue" onClick={onClose}>Done</button></div></Dialog>;
  return <Dialog title="Create an API key" onClose={onClose}><form onSubmit={(e) => { e.preventDefault(); void run('Creating', async () => { setSecret((await call('POST', '/api-keys', { name, scopes: [read && 'read', prov && 'provider'].filter(Boolean) })).secret); }); }}>
    <Field label="Name" hint="So you can tell keys apart.">{(p) => <input {...p} maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder="Reporting server" />}</Field><label className="check"><input type="checkbox" checked={read} onChange={(e) => setRead(e.target.checked)} /><span>Read balances, agents and payments</span></label><label className="check"><input type="checkbox" checked={prov} onChange={(e) => setProv(e.target.checked)} /><span>Act as your provider: ask for payments, accept receipts, refund</span></label>
    <p className="hint">No API key can move your money or change a limit.</p>{error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !name.trim() || (!read && !prov)}><Busy on={busy} busy="Creating">Create key</Busy></button></div></form></Dialog>;
}
function NewOwner({ onClose }: { onClose(): void }) {
  const { data, tx } = useRovix(), { busy, error, run } = useAction(), [to, set] = useState(''), ok = isAddress(to, { strict: false });
  return <Dialog title="Change owner" onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run('Confirm in your wallet', () => tx({ address: data!.account.address, abi: RovixAccountAbi, functionName: 'transferOwnership', args: [getAddress(to)] }), 'Offered. The new wallet has to accept')) onClose(); }}>
    <p>The new wallet takes full control once it calls <code>acceptOwnership</code> on the account contract. Until then nothing changes, and you can offer it to someone else. Your sessions and API keys end when it accepts.</p><Field label="New owner's address" error={to && !ok ? 'That is not an address.' : undefined}>{(p) => <input {...p} className="m" spellCheck={false} value={to} onChange={(e) => set(e.target.value.trim())} placeholder="0x..." />}</Field>{error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn stop" disabled={!!busy || !ok}><Busy on={busy} busy="Confirm in your wallet">Offer ownership</Busy></button></div></form></Dialog>;
}
