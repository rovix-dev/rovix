'use client';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { call, useAction, useLoad, useRovix } from './state';
import { Busy, Copy, Dialog, Skeleton, when } from './ui';

interface App { id: string; name: string; createdAt: string; lastUsedAt: string | null }
/** Claude, ChatGPT and other apps that can see this account. */
export function AppsRow() {
  const { data, reload } = useLoad<{ connections: App[] }>('/connections'), [open, setOpen] = useState(false), n = data?.connections.length ?? 0;
  return <><tr><th scope="row">Connected apps</th><td>{n ? data!.connections.map((x) => x.name).slice(0, 3).join(', ') : 'See this account from Claude or ChatGPT.'}</td><td><button type="button" className="btn small quiet" onClick={() => setOpen(true)}>{n ? 'Manage' : 'Connect'}</button></td></tr>
    {open && <Apps apps={data?.connections} reload={reload} onClose={() => setOpen(false)} />}</>;
}
function Apps({ apps, reload, onClose }: { apps?: App[]; reload(): void; onClose(): void }) {
  const { busy, error, run } = useAction(), [url, setUrl] = useState('');
  useEffect(() => setUrl(`${location.origin}/mcp`), []);
  return <Dialog title="Connected apps" onClose={onClose}>
    <p>In Claude or ChatGPT, add a custom connector with this address. It can show your account and pause an agent. It can never pay.</p>
    <div className="row" style={{ marginTop: 16 }}><code className="m addr">{url}</code><Copy text={url} label="Copy address" main /></div>
    {error && <p className="err" role="alert">{error}</p>}
    {!!apps?.length && <table className="rows acts" style={{ marginTop: 28 }}><tbody>{apps.map((x) => <tr key={x.id}><th scope="row">{x.name}</th><td>Last used {when(x.lastUsedAt ?? x.createdAt)}</td><td><button type="button" className="btn small quiet" disabled={!!busy} onClick={() => run(x.id, async () => { await call('DELETE', `/connections/${x.id}`); reload(); }, `${x.name} is disconnected`)}>Disconnect</button></td></tr>)}</tbody></table>}
  </Dialog>;
}

/** An app has sent the owner here to ask. Nothing is shared until they say so. */
export function Allow() {
  const { data } = useRovix(), { busy, error, run } = useAction(), [who, setWho] = useState<{ name: string; goesTo: string }>(), [bad, setBad] = useState('');
  const ask = useMemo(() => Object.fromEntries(new URLSearchParams(typeof location === 'undefined' ? '' : location.search)), []);
  useEffect(() => { const { scope: _, ...a } = ask; call('POST', '/allow/describe', a).then(setWho).catch((e) => setBad(e.message)); }, [ask]);
  if (bad || !data) return <><h1 className="d d2">This link does not work</h1><p className="lede">{bad}</p><p><Link className="btn quiet" href="/app">Go to Overview</Link></p></>;
  if (!who) return <Skeleton rows={3} />;
  return <>
    <h1 className="d d2">Connect {who.name}?</h1>
    <p className="lede">Only say yes if you just asked for this in {who.name}.</p>
    <table className="rows" style={{ margin: '28px 0' }}><tbody>
      <tr><th scope="row">It can</th><td>See your balance, agents, limits and payments. Pause an agent.</td></tr>
      <tr><th scope="row">It can never</th><td>Pay, withdraw, raise a limit or resume an agent.</td></tr>
      <tr><th scope="row">You go back to</th><td className="m">{who.goesTo}</td></tr>
    </tbody></table>
    {error && <p className="err" role="alert">{error}</p>}
    <div className="row"><button type="button" className="btn blue" disabled={!!busy} onClick={() => run('Connecting', async () => { const { scope: _, ...a } = ask; location.assign((await call('POST', '/allow', a)).to); })}><Busy on={busy} busy="Connecting">Connect</Busy></button><Link className="btn quiet" href="/app">No, go to Overview</Link></div>
  </>;
}
