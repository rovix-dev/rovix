'use client';
import { useState } from 'react';
import { getAddress, isAddress, type Address } from 'viem';
import { RovixProtocolAbi, RovixRevenueAbi, RovixSharesV2Abi as RovixSharesAbi } from '@contracts/abi';
import { parseUsd } from '@/lib/money';
import { call, useAction, useLoad, useRovix } from './state';
import { Addr, Busy, Dialog, Empty, Field, Money, Skeleton, usd, when } from './ui';

interface Operator { address: Address; ours: boolean; active: boolean; readyAt: number | null; gas: string }
interface View { protocol: Address; revenue: Address; paused: boolean; operators: Operator[]; earned: string; collected: string; problems: { code: string; what: string; since: string | null }[]; shares: Address | null; toAdd: { symbol: string; name: string; token: Address; pool: Address; feed: Address; liquidity: number; readyAt: number | null }[] }
const NOTED = ['ai_key', 'not_recorded', 'job', 'behind'];

/** For the wallet that runs Rovix. Every button is a transaction that wallet signs, so signing in alone changes nothing. */
export function Admin() {
  const { tx, health } = useRovix(), { data: v, error: why, reload } = useLoad<View>(health.admin ? '/admin' : null), { busy, error, run } = useAction(), [open, setOpen] = useState<'collect' | 'key' | null>(null);
  if (!health.admin) return <Empty title="Nothing here"><p>This page is for the wallet that runs Rovix.</p></Empty>;
  if (why) return <Empty title="Could not load this"><p>{why}</p><button type="button" className="btn quiet" onClick={() => reload()}>Try again</button></Empty>;
  if (!v) return <Skeleton rows={4} />;
  const act = (key: string, functionName: string, args: unknown[], done: string) => run(key, async () => { await tx({ address: v.protocol, abi: RovixProtocolAbi, functionName, args }); reload(); }, done);
  return <>
    <div className="head"><h1 className="d d2">Running Rovix</h1></div>
    {error && <p className="err" role="alert">{error}</p>}
    <table className="rows acts" style={{ marginTop: 20 }}><tbody>
      <tr><th scope="row">Payments</th><td>{v.paused ? 'Paused for everyone. People can still withdraw.' : 'Running. Pausing stops every payment and trade, and never a withdrawal.'}</td><td><button type="button" className={`btn small ${v.paused ? 'blue' : 'stop'}`} disabled={!!busy} onClick={() => act('pause', 'setPaused', [!v.paused], v.paused ? 'Payments are running again' : 'Payments are paused')}><Busy on={busy === 'pause' ? 'Confirm in your wallet' : null} busy="Confirm in your wallet">{v.paused ? 'Start again' : 'Pause'}</Busy></button></td></tr>
      <tr><th scope="row">Earned</th><td>{usd(v.earned)} waiting. {usd(v.collected)} taken out so far.</td><td><button type="button" className="btn small quiet" disabled={!!busy || v.earned === '0'} onClick={() => setOpen('collect')}>Take out</button></td></tr>
    </tbody></table>
    <h2 className="d d3" style={{ margin: '48px 0 8px' }}>Needs a look</h2>
    {!v.problems.length ? <p>Nothing. Everything is working.</p> : <table className="rows acts"><tbody>{v.problems.map((p, i) => <tr key={i}><th scope="row">{p.since ? when(p.since) : 'Now'}</th><td>{p.what}</td><td>{NOTED.includes(p.code) && <button type="button" className="btn small quiet" disabled={!!busy} onClick={() => run(p.code, async () => { await call('DELETE', `/admin/problems/${p.code}`); reload(); }, 'Cleared')}>Clear</button>}</td></tr>)}</tbody></table>}
    <h2 className="d d3" style={{ margin: '48px 0 8px' }}>Server keys</h2>
    <p style={{ maxWidth: '42em', marginBottom: 14 }}>The server signs with one of these. If its key is stolen, remove it here at once. A new one can only start two days after it is announced, so keep a spare ready.</p>
    <table className="rows acts"><tbody>{v.operators.map((o) => { const ready = o.readyAt !== null && o.readyAt * 1000 <= Date.now(); return <tr key={o.address}><th scope="row"><Addr value={o.address} /></th><td>{o.ours ? 'This server. ' : ''}{o.active ? `Working, with ${Number(o.gas).toFixed(5)} ETH for fees.` : o.readyAt === null ? 'Removed.' : ready ? 'Ready to start.' : `Can start ${new Date(o.readyAt * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.`}</td><td>
      {!o.active && ready && <button type="button" className="btn small blue" disabled={!!busy} onClick={() => act(o.address, 'startOperator', [o.address], 'It can sign now')}><Busy on={busy === o.address ? 'Confirm in your wallet' : null} busy="Confirm in your wallet">Start it</Busy></button>}{' '}
      {(o.active || o.readyAt !== null) && <button type="button" className="btn small quiet" disabled={!!busy} onClick={() => { if (!o.ours || window.confirm('This is the key the server uses now. Payments will stop until another one is working. Remove it?')) void act(`x${o.address}`, 'removeOperator', [o.address], 'It can no longer sign'); }}><Busy on={busy === `x${o.address}` ? 'Confirm in your wallet' : null} busy="Confirm in your wallet">Remove</Busy></button>}</td></tr>; })}</tbody></table>
    <div className="row" style={{ marginTop: 20 }}><button type="button" className="btn quiet" onClick={() => setOpen('key')}>Add a spare key</button></div>
    {v.shares && v.toAdd.length > 0 && <><h2 className="d d3" style={{ margin: '48px 0 8px' }}>Stocks you could add</h2>
      <p style={{ maxWidth: '42em', marginBottom: 14 }}>Pairs on Quadra with a Chainlink price feed and a deep USDC pool. Check the feed and pool yourself first. Each starts two days after you announce it.</p>
      <table className="rows acts"><tbody>{v.toAdd.map((x) => { const ready = x.readyAt !== null && x.readyAt * 1000 <= Date.now(), list = (fn: string, done: string) => run(x.token, async () => { await tx({ address: v.shares!, abi: RovixSharesAbi, functionName: fn, args: [{ token: x.token, pool: x.pool, feed: x.feed }] }); reload(); }, done); return <tr key={x.token}><th scope="row">{x.symbol}</th><td>{x.name}. ${x.liquidity.toLocaleString('en-US')} in its pool.{x.readyAt !== null && !ready && ` Can start ${new Date(x.readyAt * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.`}</td><td>{(x.readyAt === null || ready) && <button type="button" className={`btn small ${ready ? 'blue' : 'quiet'}`} disabled={!!busy} onClick={() => (ready ? list('start', `Agents can pay with ${x.symbol}`) : list('announce', `${x.symbol} can start in two days`))}><Busy on={busy === x.token ? 'Confirm in your wallet' : null} busy="Confirm in your wallet">{ready ? 'Start it' : 'Announce it'}</Busy></button>}</td></tr>; })}</tbody></table></>}
    {open === 'collect' && <Collect v={v} done={reload} onClose={() => setOpen(null)} />}{open === 'key' && <Spare act={act} busy={busy} onClose={() => setOpen(null)} />}
  </>;
}
function Collect({ v, done, onClose }: { v: View; done(): void; onClose(): void }) {
  const { tx, me } = useRovix(), { busy, error, run } = useAction(), [amount, setAmount] = useState(''), [what, setWhat] = useState('AI models'), n = parseUsd(amount), max = BigInt(v.earned);
  return <Dialog title="Take out earnings" onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run('Confirm in your wallet', async () => { await tx({ address: v.revenue, abi: RovixRevenueAbi, functionName: 'deduct', args: [me!.wallet, n!, what.trim()] }); done(); }, `${usd(n!)} is in your wallet`)) onClose(); }}>
    <Money label="Amount" value={amount} set={setAmount} max={max} hint="Goes to the wallet you signed in with." />
    <Field label="What it is for" hint="Written on Base for anyone to read, such as a cost you paid.">{(p) => <input {...p} maxLength={60} value={what} onChange={(e) => setWhat(e.target.value)} />}</Field>
    {error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !n || n > max || !what.trim()}><Busy on={busy} busy="Confirm in your wallet">Take out {n ? usd(n) : ''}</Busy></button></div></form></Dialog>;
}
function Spare({ act, busy, onClose }: { act(key: string, fn: string, args: unknown[], done: string): Promise<boolean>; busy: string | null; onClose(): void }) {
  const [to, set] = useState(''), ok = isAddress(to, { strict: false });
  return <Dialog title="Add a spare key" onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await act('announce', 'announceOperator', [getAddress(to)], 'Announced. It can start in two days')) onClose(); }}>
    <p>Make a new wallet for this and use it for nothing else. Put only its address here. Its private key goes into your host&rsquo;s settings, and only if you ever need it.</p>
    <Field label="Its address" error={to && !ok ? 'That is not an address.' : undefined}>{(p) => <input {...p} className="m" spellCheck={false} value={to} onChange={(e) => set(e.target.value.trim())} placeholder="0x..." />}</Field>
    <div className="row end-row"><button className="btn blue" disabled={!!busy || !ok}><Busy on={busy === 'announce' ? 'Confirm in your wallet' : null} busy="Confirm in your wallet">Announce it</Busy></button></div></form></Dialog>;
}
