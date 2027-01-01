'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { encodeFunctionData, formatUnits, getAddress, isAddress, parseAbi, parseUnits, zeroAddress, type Address } from 'viem';
import { RovixAccountAbi, RovixSharesV2Abi as RovixSharesAbi, RovixVaultV2Abi as RovixVaultAbi } from '@contracts/abi';
import { formatCents, parseUsd } from '@/lib/money';
import { QUADRA } from '@/lib/network';
import { useAction, useLoad, useRovix, type Agent } from './state';
import { at, shares, useStocks, type Holding, type Left, type Stocks } from './use-stocks';
import { useAsked, usd } from './ui';
import { erc20 } from './funds';
import { chainReader } from './signing';
import { NETWORK } from './wallet';
import { Busy, Copy, Dialog, Field, Fold, Money, Skeleton } from './ui';

export const parse = (v: string) => (/^\d{0,12}(\.\d{0,8})?$/.test(v) && /\d/.test(v) ? parseUnits(v, 8) : null);

export function Shares({ label, value, set, max, price, hint }: { label: string; value: string; set(v: string): void; max?: bigint; price: string | null; hint?: string }) {
  const n = parse(value), bad = value && n === null ? 'Enter a number of shares, such as 0.5.' : n !== null && max !== undefined && n > max ? `The most is ${shares(max)}.` : undefined, worth = n === null ? null : at(n, price);
  return <Field label={label} hint={worth !== null && n ? `About ${formatCents(worth)}.` : hint} error={bad}>{(p) => <div className="money"><input {...p} inputMode="decimal" autoComplete="off" value={value} placeholder="0.00" onChange={(e) => set(e.target.value)} />{!!max && <button type="button" onClick={() => set(shares(max))}>Use all</button>}</div>}</Field>;
}
/** Said once, by this wallet in this browser. */
const saidKey = (owner: string) => `rovix-stocks-${owner.toLowerCase()}`;
export const said = (owner: string) => { try { return localStorage.getItem(saidKey(owner)) === '1'; } catch { return false; } };
export const remember = (owner: string) => { try { localStorage.setItem(saidKey(owner), '1'); } catch {} };
export const Sure = ({ on, set }: { on: boolean; set(v: boolean): void }) => <label className="check"><input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} /><span>I am not in the United States or a US person, and I may hold and trade these where I live</span></label>;

/** Opens the vault first where it has to be. Anything sent there earlier is already waiting. */
function useVault() {
  const { data, tx } = useRovix(), account = data!.account.address;
  return async (s: Stocks, functionName: string, args: readonly unknown[], say: (t: string) => void = () => {}) => {
    if (!s.opened) { say('Confirm 1 of 2: open your vault'); await tx({ address: s.hub, abi: RovixSharesAbi, functionName: 'open', args: [account] }); say('Confirm 2 of 2'); } else say('Confirm in your wallet');
    return tx({ address: s.vault, abi: RovixVaultAbi, functionName, args, patient: !s.opened });
  };
}

export function StockSection() {
  const { data, tx } = useRovix(), s = useStocks(), { busy, error, run } = useAction(), [out, setOut] = useState<Holding | null>(null), [house, setHouse] = useState<Holding | null>(null), [add, setAdd] = useAsked('stock');
  if (!s) return null;
  return <section className="block" aria-labelledby="stocks"><div className="head"><h2 id="stocks" className="d d3">Stocks</h2><button type="button" className="btn small blue" onClick={() => setAdd(true)}>Add a stock</button></div>
    {!s.holdings.length ? <p className="lede">Let your agents pay from stocks you hold. You keep the rest.</p> : <table className="rows acts"><tbody>{s.holdings.map((h) => <tr key={h.token}><th scope="row">{h.name}</th><td>{shares(h.units)} {h.symbol}{h.value !== null && `, about ${formatCents(h.value)}`}{h.line && <span className="hint" style={{ display: 'block' }}>{h.line.spare === '0' ? `Agents wait until it is worth more than ${formatCents(h.line.keep)}` : `Agents can spend ${formatCents(h.line.spare)}, its gain above ${formatCents(h.line.keep)}`}</span>}</td><td><div className="row">{s.canLine && h.price !== null && <button type="button" className="btn small quiet" onClick={() => setHouse(h)}>House Money</button>}<button type="button" className="btn small quiet" onClick={() => setOut(h)}>Withdraw</button></div></td></tr>)}</tbody></table>}
    <Earned s={s} />
    {s.holdings.length > 0 && !s.budgets.length && <p style={{ marginTop: 16 }}>{data!.agents.some((x) => x.status !== 'disabled') ? <>Now <Link href="/app/agents">open an agent</Link> and choose what it may use.</> : <>Now <Link href="/app/agents?do=add">add an agent</Link> that pays with it.</>}</p>}
    {s.inAccount.map((x) => <p key={x.token} className="row" style={{ marginTop: 16 }}><span>{shares(x.units)} {x.symbol} is in your account, where agents cannot use it.</span><button type="button" className="btn small quiet" disabled={!!busy} onClick={() => run(x.token, () => tx({ address: data!.account.address, abi: RovixAccountAbi, functionName: 'withdrawToken', args: [x.token, s.vault, BigInt(x.units)] }), `${x.symbol} is ready to use`)}><Busy on={busy === x.token ? 'Confirm in your wallet' : null} busy="Confirm in your wallet">Move it</Busy></button></p>)}
    {s.older.map((x) => <Older key={x.token} s={s} x={x} />)}
    {error && <p className="err" role="alert">{error}</p>}
    <QuadraFees s={s} />
    {add && <AddStock s={s} onClose={() => setAdd(false)} />}{out && <WithdrawStock s={s} h={out} onClose={() => setOut(null)} />}{house && <House s={s} h={house} onClose={() => setHouse(null)} />}
  </section>;
}

/** What gains have paid for, and what is left of them. */
function Earned({ s }: { s: Stocks }) {
  const on = s.holdings.filter((h) => h.line); if (!on.length) return null;
  const left = on.reduce((n, h) => n + BigInt(h.line!.spare), 0n), spent = on.reduce((n, h) => n + BigInt(h.line!.spent), 0n);
  return <p className="lede" style={{ marginTop: 18 }}>Your stocks have earned <b>{formatCents(left + spent)}</b> for your agents.{spent > 0n && ` ${formatCents(spent)} is spent.`}</p>;
}

/** Draws the line: agents spend what the stock is worth above it. */
function House({ s, h, onClose }: { s: Stocks; h: Holding; onClose(): void }) {
  const vault = useVault(), { busy, error, run } = useAction(), [step, setStep] = useState(''), worth = BigInt(h.value ?? 0), [v, set] = useState(() => formatUnits(h.line ? BigInt(h.line.keep) : worth, 6)), n = parseUsd(v), now = h.line ? BigInt(h.line.keep) : null;
  const save = async (keep: bigint, key: string, done: string) => { if (await run(key, () => vault(s, 'setLine', [h.token, keep], setStep), done)) onClose(); };
  return <Dialog title="House Money" onClose={onClose}><form onSubmit={(e) => { e.preventDefault(); void save(n!, 'go', `Agents spend only what ${h.symbol} gains`); }}>
    <p>Agents spend only what {h.symbol} gains. Choose what to keep. When it is worth more than that, they can use the difference. When it is not, they stop.</p>
    <Money label="Keep at least" value={v} set={set} hint={!n ? `It is worth ${formatCents(worth)} now.` : worth > n ? `It is worth ${formatCents(worth)} now, so agents could spend ${formatCents(worth - n)}.` : `It is worth ${formatCents(worth)} now, so agents wait for it to rise.`} />
    <p className="hint" style={{ marginTop: 14 }}>This limits your agents. It does not stop the price from falling. Adding stock raises the line, and taking some out lowers it.</p>
    {error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !n || n === now}><Busy on={busy === 'go' ? step : null} busy={step}>{h.line ? 'Save' : 'Turn on'}</Busy></button>{h.line && <button type="button" className="btn quiet" disabled={!!busy} onClick={() => void save(0n, 'off', `Agents can use ${h.symbol} without a line`)}><Busy on={busy === 'off' ? step : null} busy={step}>Turn off</Busy></button>}</div></form></Dialog>;
}

/** A stock in a vault from before. It goes straight to the new one, and the agents that could use it still can. */
function Older({ s, x }: { s: Stocks; x: Left }) {
  const { data, tx } = useRovix(), { busy, error, run } = useAction(), [step, setStep] = useState('');
  const move = async () => {
    const give = x.budgets.filter((b) => { const a = data!.agents.find((y) => y.number === b.agent); return a && !s.budgets.some((y) => y.agentId === a.id && y.token === x.token); }), all = 1 + give.length; let opened = s.opened;
    setStep(all > 1 ? `Confirm 1 of ${all}: move it` : 'Confirm in your wallet'); await tx({ address: x.vault, abi: RovixVaultAbi, functionName: 'withdraw', args: [x.token, s.vault, BigInt(x.units)] });
    for (const [i, b] of give.entries()) { setStep(`Confirm ${i + 2} of ${all}: let an agent use it`); await tx({ ...budgetTx({ ...s, opened }, data!.account.address, b.agent, x.token, BigInt(b.units)), patient: !opened }); opened = true; }
  };
  return <div style={{ marginTop: 16 }}><p className="row"><span>{shares(x.units)} {x.symbol} is in your earlier vault, where agents cannot use it now.</span><button type="button" className="btn small blue" disabled={!!busy} onClick={() => run('move', move, `${x.symbol} is moved`)}><Busy on={busy && step} busy={step}>Move it</Busy></button></p>{error && <p className="err" role="alert">{error}</p>}</div>;
}

function AddStock({ s, onClose }: { s: Stocks; onClose(): void }) {
  const { data, tx, version } = useRovix(), { busy, error, run } = useAction(), owner = data!.account.owner, [mine, setMine] = useState<Record<string, bigint>>(), [pick, setPick] = useState(''), [v, set] = useState(''), [sure, setSure] = useState(() => said(data!.account.owner)), [asks] = useState(!sure), n = parse(v);
  useEffect(() => { void Promise.all(s.listed.map(async (x) => [x.token, await chainReader().readContract({ address: x.token, abi: erc20, functionName: 'balanceOf', args: [owner] }).catch(() => 0n)] as const)).then((r) => setMine(Object.fromEntries(r))); }, [owner, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const have = s.listed.filter((x) => mine?.[x.token]), h = have.find((x) => x.token === pick) ?? have[0], max = h ? mine![h.token] : 0n;
  const send = <><p style={{ marginBottom: 12 }}>Send any of these on {NETWORK.name}: {s.listed.map((x) => x.symbol).join(', ')}. Only Coinbase&rsquo;s own tokens work.</p><div className="row"><code className="m addr">{s.vault}</code><Copy text={s.vault} label="Copy address" /></div></>;
  return <Dialog title="Add a stock" onClose={onClose}>{!mine ? <Skeleton rows={3} /> : !h ? <><p style={{ marginBottom: 14 }}>Your wallet holds none that Rovix can pay with. You can send some from anywhere else.</p>{send}</> : <form onSubmit={async (e) => { e.preventDefault(); if (await run('Confirm in your wallet', () => tx({ address: h.token, abi: erc20, functionName: 'transfer', args: [s.vault, n!] }), `${shares(n!)} ${h.symbol} added`)) { remember(owner); onClose(); } }}>
    {have.length > 1 && <Field label="Stock">{(p) => <select {...p} value={h.token} onChange={(e) => { setPick(e.target.value); set(''); }}>{have.map((x) => <option key={x.token} value={x.token}>{x.name}</option>)}</select>}</Field>}
    <Shares label={`Shares of ${h.symbol}`} value={v} set={set} max={max} price={h.price} hint={`You have ${shares(max)} in your wallet.`} />
    {asks && <Sure on={sure} set={setSure} />}
    {error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !n || n > max || !sure}><Busy on={busy} busy="Confirm in your wallet">Add {h.symbol}</Busy></button></div><Fold title="Send from somewhere else">{send}</Fold></form>}</Dialog>;
}

function WithdrawStock({ s, h, onClose }: { s: Stocks; h: Holding; onClose(): void }) {
  const { data } = useRovix(), vault = useVault(), { busy, error, run } = useAction(), [step, setStep] = useState(''), [v, set] = useState(''), [to, setTo] = useState<string>(data!.account.owner), n = parse(v), ok = isAddress(to, { strict: false });
  return <Dialog title={`Withdraw ${h.symbol}`} onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run('go', () => vault(s, 'withdraw', [h.token, getAddress(to), n!], setStep), `${shares(n!)} ${h.symbol} withdrawn`)) onClose(); }}>
    <Shares label="Shares" value={v} set={set} max={BigInt(h.units)} price={h.price} /><Field label="To" hint={`On ${NETWORK.name}. This cannot be undone.`} error={!ok ? 'That is not an address.' : undefined}>{(p) => <input {...p} className="m" spellCheck={false} value={to} onChange={(e) => setTo(e.target.value.trim())} />}</Field>
    {error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !n || n > BigInt(h.units) || !ok}><Busy on={busy && step} busy={step}>Withdraw</Busy></button></div></form></Dialog>;
}

/** Lets an agent use a stock, and opens the vault on the way if this is the first time. */
export const budgetTx = (s: Stocks, account: Address, agent: string, token: Address, units: bigint) => (s.opened ? { address: s.vault, abi: RovixVaultAbi, functionName: 'setBudgets', args: [BigInt(agent), [token], [units]] } : { address: s.hub, abi: RovixSharesAbi, functionName: 'openWith', args: [account, BigInt(agent), [token], [units]] });

/** How much of a stock one agent may pay with. */
export function StockBudget({ a, onClose }: { a: Agent; onClose(): void }) {
  const { data, tx } = useRovix(), s = useStocks(), { busy, error, run } = useAction(), [pick, setPick] = useState(''), [typed, set] = useState<string | null>(null), [sure, setSure] = useState(false);
  const h = s?.holdings.find((x) => x.token === pick) ?? s?.holdings[0], now = BigInt(s?.budgets.find((b) => b.agentId === a.id && b.token === h?.token)?.units ?? 0), v = typed ?? (now ? shares(now) : ''), n = v ? parse(v) : 0n, [first] = useState(() => !said(data!.account.owner));
  const save = () => tx(budgetTx(s!, data!.account.address, a.number, h!.token, n!)), worth = h && n ? at(n, h.price) : null;
  return <Dialog title={`Stocks for ${a.name}`} onClose={onClose}>{!s || !h ? <Skeleton rows={3} /> : <form onSubmit={async (e) => { e.preventDefault(); if (await run('Confirm in your wallet', save, n ? `${a.name} can pay with ${h.symbol}` : `${a.name} can no longer pay with ${h.symbol}`)) { remember(data!.account.owner); onClose(); } }}>
    <p>It uses its USDC first, then these. Its limits in dollars still apply.</p>
    {s.holdings.length > 1 && <Field label="Stock">{(p) => <select {...p} value={h.token} onChange={(e) => { setPick(e.target.value); set(null); }}>{s.holdings.map((x) => <option key={x.token} value={x.token}>{x.name}</option>)}</select>}</Field>}
    <Shares label={`Shares of ${h.symbol} it can use`} value={v} set={set} max={BigInt(h.units)} price={h.price} hint={`You hold ${shares(h.units)}.`} />
    {first && <Sure on={sure} set={setSure} />}
    {worth !== null && worth > BigInt(a.limits.daily) && <p className="hint" style={{ marginTop: 14 }}>Its limit is {usd(a.limits.daily)} a day. You can change that on its page.</p>}
    <p className="hint" style={{ marginTop: 14 }}>Never sold more than {Number(s.slippageBps) / 100}% below its price feed. Paying with a stock can be taxed.</p>
    {error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || n === null || n > BigInt(h.units) || n === now || (first && !sure)}><Busy on={busy} busy="Confirm in your wallet">Save</Busy></button></div></form>}</Dialog>;
}
// ------------------------------------------------------------------ Quadra

interface Side { vault?: Address; token: Address; symbol: string; decimals: number; amount: string }
interface Coin { token: Address; symbol: string; name: string; pair: string; to: 'wallet' | 'vault' | 'older' | 'elsewhere'; recipient: Address; waiting: Side[]; page: string }
const quadraAbi = parseAbi(['function setCreatorRecipient(address token, address recipient)', 'function collect(address token) returns (uint256, uint256)']);
const small = (x: Side) => { const n = Number(formatUnits(BigInt(x.amount), x.decimals)); return `${n >= 1000 ? Math.floor(n).toLocaleString('en-US') : n.toLocaleString('en-US', { maximumSignificantDigits: 4 })} ${x.symbol}`; };

/** Creator fees of coins launched on Quadra. Asked for only when someone opens this. */
function QuadraFees({ s }: { s: Stocks }) {
  const [open, setOpen] = useState(false); if (NETWORK.id !== QUADRA.chain && !process.env.NEXT_PUBLIC_ROVIX_LOCAL_RPC) return null;
  return <details className="fold" onToggle={(e) => setOpen(e.currentTarget.open)}><summary>Creator fees from Quadra</summary><div>{open && <Coins s={s} />}</div></details>;
}
function Coins({ s }: { s: Stocks }) {
  const { data, tx } = useRovix(), vault = useVault(), [extra, setExtra] = useState(''), { data: q, error: why, reload } = useLoad<{ coins: Coin[]; other: Side[] }>(`/quadra/coins${extra ? `?add=${extra}` : ''}`), { busy, error, run } = useAction(), [step, setStep] = useState(''), [typed, set] = useState('');
  if (why && !q) return <><p className="err" role="alert">{why}</p><button type="button" className="btn small quiet" onClick={() => { setExtra(''); reload(); }}>Try again</button></>;
  if (!q) return <Skeleton rows={2} />;
  const go = (key: string, work: () => Promise<unknown>, done: string) => run(key, async () => { setStep('Confirm in your wallet'); await work(); reload(); }, done), label = (key: string, t: string) => <Busy on={busy === key ? step : null} busy={step}>{t}</Busy>;
  const join = async (c: Coin) => { if (!s.opened) { setStep('Confirm 1 of 2: open your vault'); await tx({ address: s.hub, abi: RovixSharesAbi, functionName: 'open', args: [data!.account.address] }); setStep('Confirm 2 of 2: send the fees here'); } await tx({ address: QUADRA.factory, abi: quadraAbi, functionName: 'setCreatorRecipient', args: [c.token, s.vault], patient: !s.opened }); };
  // Fees that still go to an earlier vault. That vault is the one that has to say where they go next.
  const follow = async (c: Coin) => { await tx({ address: c.recipient, abi: RovixVaultAbi, functionName: 'act', args: [QUADRA.factory, 0n, encodeFunctionData({ abi: quadraAbi, functionName: 'setCreatorRecipient', args: [c.token, s.vault] })] }); };
  const leave = (c: Coin) => vault(s, 'act', [QUADRA.factory, 0n, encodeFunctionData({ abi: quadraAbi, functionName: 'setCreatorRecipient', args: [c.token, data!.account.owner] })], setStep);
  return <>
    <p style={{ maxWidth: '40em', marginBottom: 14 }}>Send your share of a coin&rsquo;s trading fees straight to your stocks here. Part arrives in the stock it is paired with and part in the coin itself. You can turn it off any time.</p>
    {!q.coins.length ? <p className="hint">No coins found for your wallet.</p> : <table className="rows acts"><tbody>{q.coins.map((c) => { const w = c.waiting.filter((x) => BigInt(x.amount) > 0n); return <tr key={c.token}><th scope="row"><a href={c.page} target="_blank" rel="noreferrer">{c.symbol}</a></th><td>{w.length ? `${w.map(small).join(' and ')} waiting` : 'Nothing waiting'}{c.to === 'wallet' && '. Goes to your wallet'}{c.to === 'older' && '. Goes to your earlier vault'}{c.to === 'elsewhere' && '. Goes to another address'}</td><td><div className="row">
      {c.to === 'vault' && w.length > 0 && <button type="button" className="btn small blue" disabled={!!busy} onClick={() => go(`c${c.token}`, () => tx({ address: QUADRA.factory, abi: quadraAbi, functionName: 'collect', args: [c.token] }), 'Collected')}>{label(`c${c.token}`, 'Collect')}</button>}
      {c.to === 'older' && <button type="button" className="btn small blue" disabled={!!busy} onClick={() => go(`f${c.token}`, () => follow(c), 'Its fees come here now')}>{label(`f${c.token}`, 'Send fees here')}</button>}
      {c.to === 'wallet' && <button type="button" className="btn small blue" disabled={!!busy} onClick={() => go(`j${c.token}`, () => join(c), 'Its fees come here now')}>{label(`j${c.token}`, 'Send fees here')}</button>}
      {c.to === 'vault' && <button type="button" className="btn small quiet" disabled={!!busy} onClick={() => go(`l${c.token}`, () => leave(c), 'Its fees go to your wallet again')}>{label(`l${c.token}`, 'Turn off')}</button>}</div></td></tr>; })}</tbody></table>}
    {q.other.length > 0 && <table className="rows acts" style={{ marginTop: 14 }}><tbody>{q.other.map((x) => <tr key={`${x.vault}${x.token}`}><th scope="row">{x.symbol}</th><td>{small(x)} here. Agents cannot pay with it.</td><td><button type="button" className="btn small quiet" disabled={!!busy} onClick={() => go(`w${x.vault}${x.token}`, () => (x.vault && x.vault !== s.vault ? tx({ address: x.vault, abi: RovixVaultAbi, functionName: 'withdraw', args: [x.token ?? zeroAddress, data!.account.owner, BigInt(x.amount)] }) : vault(s, 'withdraw', [x.token ?? zeroAddress, data!.account.owner, BigInt(x.amount)], setStep)), `${x.symbol} is in your wallet`)}>{label(`w${x.vault}${x.token}`, 'Withdraw')}</button></td></tr>)}</tbody></table>}
    {(error || why) && <p className="err" role="alert">{error || why}</p>}
    <form style={{ maxWidth: '34em' }} onSubmit={(e) => { e.preventDefault(); if (isAddress(typed.trim(), { strict: false })) setExtra(typed.trim()); }}><Field label="Coin missing?">{(p) => <div className="money"><input {...p} className="m" placeholder="Paste its address" spellCheck={false} autoComplete="off" value={typed} onChange={(e) => set(e.target.value)} /><button disabled={!isAddress(typed.trim(), { strict: false })}>Find it</button></div>}</Field></form>
  </>;
}
