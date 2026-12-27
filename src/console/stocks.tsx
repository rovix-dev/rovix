'use client';
import { useState } from 'react';
import { formatUnits, getAddress, isAddress, parseUnits, type Address } from 'viem';
import { RovixAccountAbi } from '@contracts/abi';
import { formatCents } from '@/lib/money';
import { useAction, useLoad, useRovix, type Agent } from './state';
import { NETWORK } from './wallet';
import { Busy, Copy, Dialog, Field, Fold, Skeleton } from './ui';

export interface Holding { token: Address; symbol: string; name: string; units: string; price: string | null; value: string | null }
export interface Stocks { slippageBps: string; holdings: Holding[]; budgets: { agentId: string; token: Address; units: string }[]; listed: { token: Address; symbol: string; name: string; price: string | null }[] }
/** Undefined while loading, or where stocks are not offered. */
export function useStocks(): Stocks | undefined { const { health } = useRovix(); return useLoad<Stocks>(health.stocks ? '/stocks' : null).data; }

export const shares = (u: string | bigint) => formatUnits(BigInt(u), 8);
const parse = (v: string) => (/^\d{0,12}(\.\d{0,8})?$/.test(v) && /\d/.test(v) ? parseUnits(v, 8) : null);
const at = (units: bigint, price: string | null) => (price === null ? null : (units * BigInt(price)) / 10n ** 10n);

function Shares({ label, value, set, max, price, hint }: { label: string; value: string; set(v: string): void; max: bigint; price: string | null; hint?: string }) {
  const n = parse(value), bad = value && n === null ? 'Enter a number of shares, such as 0.5.' : n !== null && n > max ? `The most is ${shares(max)}.` : undefined, worth = n === null ? null : at(n, price);
  return <Field label={label} hint={worth !== null && n ? `About ${formatCents(worth)}.` : hint} error={bad}>{(p) => <div className="money"><input {...p} inputMode="decimal" autoComplete="off" value={value} placeholder="0.00" onChange={(e) => set(e.target.value)} />{max > 0n && <button type="button" onClick={() => set(shares(max))}>Use all</button>}</div>}</Field>;
}

/** Stocks held in the account. Folded away until there are some. */
export function StockSection() {
  const { data } = useRovix(), s = useStocks(), [out, setOut] = useState<Holding | null>(null), account = data!.account.address;
  if (!s) return null;
  const how = <><p style={{ marginBottom: 14, maxWidth: '40em' }}>Send any of these to your account address on {NETWORK.name}. Then open an agent and choose how much of them it may use. Bills are still paid in USDC.</p><div className="row"><code className="m addr">{account}</code><Copy text={account} label="Copy address" /></div><p className="hint" style={{ marginTop: 14 }}>{s.listed.map((x) => x.symbol).join(', ')}. Only Coinbase&rsquo;s own tokens work, and only outside the United States.</p></>;
  return <>
    {s.holdings.length > 0 && <section className="block" aria-labelledby="stocks"><h2 id="stocks" className="d d3" style={{ marginBottom: 12 }}>Stocks</h2><table className="rows acts"><tbody>{s.holdings.map((h) => <tr key={h.token}><th scope="row">{h.name}</th><td>{shares(h.units)} {h.symbol}{h.value !== null && `, about ${formatCents(h.value)}`}</td><td><button type="button" className="btn small quiet" onClick={() => setOut(h)}>Withdraw</button></td></tr>)}</tbody></table></section>}
    <Fold title="Pay with stocks you hold">{how}</Fold>
    {out && <WithdrawStock h={out} onClose={() => setOut(null)} />}
  </>;
}

function WithdrawStock({ h, onClose }: { h: Holding; onClose(): void }) {
  const { data, tx } = useRovix(), { busy, error, run } = useAction(), [v, set] = useState(''), [to, setTo] = useState<string>(data!.account.owner), n = parse(v), ok = isAddress(to, { strict: false });
  return <Dialog title={`Withdraw ${h.symbol}`} onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run('Confirm in your wallet', () => tx({ address: data!.account.address, abi: RovixAccountAbi, functionName: 'withdrawToken', args: [h.token, getAddress(to), n!] }), `${shares(n!)} ${h.symbol} withdrawn`)) onClose(); }}>
    <Shares label="Shares" value={v} set={set} max={BigInt(h.units)} price={h.price} /><Field label="To" hint={`On ${NETWORK.name}. This cannot be undone.`} error={!ok ? 'That is not an address.' : undefined}>{(p) => <input {...p} className="m" spellCheck={false} value={to} onChange={(e) => setTo(e.target.value.trim())} />}</Field>
    {error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !n || n > BigInt(h.units) || !ok}><Busy on={busy} busy="Confirm in your wallet">Withdraw</Busy></button></div></form></Dialog>;
}

/** How much of a stock one agent may sell to pay its bills. */
export function StockBudget({ a, onClose }: { a: Agent; onClose(): void }) {
  const { data, tx } = useRovix(), s = useStocks(), { busy, error, run } = useAction(), [pick, setPick] = useState(''), [typed, set] = useState<string | null>(null), [sure, setSure] = useState(false);
  const h = s?.holdings.find((x) => x.token === pick) ?? s?.holdings[0], now = BigInt(s?.budgets.find((b) => b.agentId === a.id && b.token === h?.token)?.units ?? 0), v = typed ?? (now ? shares(now) : ''), n = v ? parse(v) : 0n;
  return <Dialog title={`Stocks for ${a.name}`} onClose={onClose}>{!s || !h ? <Skeleton rows={3} /> : <form onSubmit={async (e) => { e.preventDefault(); if (await run('Confirm in your wallet', () => tx({ address: data!.account.address, abi: RovixAccountAbi, functionName: 'setStockBudget', args: [BigInt(a.number), h.token, n!] }), n ? `${a.name} can pay with ${h.symbol}` : `${a.name} can no longer pay with ${h.symbol}`)) onClose(); }}>
    <p>When its USDC runs short, just enough is sold to pay the bill. Its limits still apply.</p>
    {s.holdings.length > 1 && <Field label="Stock">{(p) => <select {...p} value={h.token} onChange={(e) => { setPick(e.target.value); set(null); }}>{s.holdings.map((x) => <option key={x.token} value={x.token}>{x.name}</option>)}</select>}</Field>}
    <Shares label={`Shares of ${h.symbol} it can sell`} value={v} set={set} max={BigInt(h.units)} price={h.price} hint={`You hold ${shares(h.units)}.`} />
    {!now && <label className="check"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /><span>I am not in the United States or a US person, and I may trade these where I live</span></label>}
    <p className="hint" style={{ marginTop: 14 }}>Never sold more than {Number(s.slippageBps) / 100}% below its price feed. Selling can be taxed.</p>
    {error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || n === null || n > BigInt(h.units) || n === now || (!now && !sure)}><Busy on={busy} busy="Confirm in your wallet">Save</Busy></button></div></form>}</Dialog>;
}
export const stockWorth = (s: Stocks | undefined, a: Agent) => s?.budgets.filter((b) => b.agentId === a.id).map((b) => { const h = s.holdings.find((x) => x.token === b.token)!, u = BigInt(b.units) < BigInt(h.units) ? b.units : h.units; return `${shares(u)} ${h.symbol}`; }) ?? [];
