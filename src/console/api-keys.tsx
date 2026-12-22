'use client';
import { useState } from 'react';
import { call, useAction, useLoad } from './state';
import { Busy, Copy, Dialog, Field, Skeleton, when } from './ui';

/** Keys for a seller's own server. Agents never need one. */
export function ApiKeys({ heading }: { heading: string }) {
  const keys = useLoad<{ keys: any[] }>('/api-keys'), [open, setOpen] = useState(false), { run } = useAction();
  return <section className="block" aria-labelledby="keys"><div className="head"><h2 id="keys" className="d d3">{heading}</h2><button type="button" className="btn small quiet" onClick={() => setOpen(true)}>Create a key</button></div>
    {!keys.data ? <Skeleton rows={2} /> : !keys.data.keys.length ? <p className="lede">Your server needs one to take payments.</p> : <div className="scroll" tabIndex={0}><table className="rows acts"><tbody>{keys.data.keys.map((k) => <tr key={k.id}><th scope="row">{k.name}</th><td>Ends in <span className="m">{k.hint}</span>, can {k.scopes.map((s: string) => (s === 'read' ? 'read your account' : 'take payments')).join(' and ')}. Last used: {when(k.lastUsedAt)}</td><td><button type="button" className="btn small quiet" onClick={() => run('Revoking', async () => { await call('DELETE', `/api-keys/${k.id}`); keys.reload(); }, 'Key revoked')}>Revoke</button></td></tr>)}</tbody></table></div>}
    {open && <NewKey onClose={() => { setOpen(false); keys.reload(); }} />}</section>;
}
function NewKey({ onClose }: { onClose(): void }) {
  const { busy, error, run } = useAction(), [name, setName] = useState(''), [read, setRead] = useState(false), [prov, setProv] = useState(true), [secret, setSecret] = useState('');
  if (secret) return <Dialog title="Copy your key now" onClose={onClose}><p>It is shown only once. Keep it on a server, never in a web page or app.</p><pre className="code" tabIndex={0} aria-label="API key">{secret}</pre><div className="row end-row"><Copy text={secret} label="Copy key" /><button type="button" className="btn blue" onClick={onClose}>Done</button></div></Dialog>;
  return <Dialog title="Create an API key" onClose={onClose}><form onSubmit={(e) => { e.preventDefault(); void run('Creating', async () => { setSecret((await call('POST', '/api-keys', { name, scopes: [read && 'read', prov && 'provider'].filter(Boolean) })).secret); }); }}>
    <Field label="Name" hint="So you can tell keys apart.">{(p) => <input {...p} maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder="My server" />}</Field><label className="check"><input type="checkbox" checked={read} onChange={(e) => setRead(e.target.checked)} /><span>Read my balances, agents and payments</span></label><label className="check"><input type="checkbox" checked={prov} onChange={(e) => setProv(e.target.checked)} /><span>Take payments and give refunds</span></label>
    <p className="hint">No API key can move your money or change a limit.</p>{error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !name.trim() || (!read && !prov)}><Busy on={busy} busy="Creating">Create key</Busy></button></div></form></Dialog>;
}
