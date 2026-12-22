'use client';
import { useEffect, useState } from 'react';
import { getAddress, isAddress, parseAbi, type Address } from 'viem';
import { RovixAccountAbi } from '@contracts/abi';
import { formatCents, parseUsd } from '@/lib/money';
import { STOCKS } from '@/lib/network';
import { useAction, useLoad, useRovix } from './state';
import { NETWORK, chainReader } from './wallet';
import { Busy, Copy, Dialog, Field, Fold, Halves, Money, Skeleton, usd, useAsked, when } from './ui';

export const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)']);
interface Entry { id: string; type: string; agentName: string | null; amount: string; received: string | null; fee: string; counterparty: string | null; txHash: string | null; createdAt: string }
const NAMES: Record<string, string> = { deposit: 'Deposit', conversion: 'Stock sold', withdrawal: 'Withdrawal', allocation: 'Set aside', credit_issue: 'Bought credits', credit_redemption: 'Redeemed credits', credit_allocation: 'Credits to agent', credit_release: 'Credits back' };

export function History({ types }: { types: string }) {
  const { data, error } = useLoad<{ entries: Entry[] }>(`/account/money?type=${types}`), [all, setAll] = useState(false);
  if (error && !data) return <p className="err" role="alert">{error}</p>;
  if (!data) return <Skeleton />;
  if (!data.entries.length) return <p className="lede">Nothing here yet.</p>;
  const rows = all ? data.entries : data.entries.slice(0, 6), out = (e: Entry) => e.type === 'withdrawal' || (e.type === 'allocation' && e.amount[0] === '-');
  return <><table className="rows hist"><thead className="sr"><tr><th>What</th><th>When</th><th>Amount</th></tr></thead><tbody>{rows.map((e) => <tr key={e.id}><th scope="row">{e.type === 'allocation' && e.amount[0] === '-' ? 'Freed up' : NAMES[e.type]}{e.agentName && `, ${e.agentName}`}{e.received && <span className="hint"> ({usd(e.received)} received)</span>}</th><td>{e.txHash && NETWORK.explorer ? <a href={`${NETWORK.explorer}/tx/${e.txHash}`} target="_blank" rel="noreferrer">{when(e.createdAt)}</a> : when(e.createdAt)}</td><td className="num">{out(e) ? '-' : ''}{usd(e.amount.replace('-', ''))}</td></tr>)}</tbody></table>{data.entries.length > 6 && !all && <button type="button" className="link" style={{ marginTop: 14 }} onClick={() => setAll(true)}>Show all {data.entries.length}</button>}</>;
}

export function MoneyPage() {
  const { data, health, wallet } = useRovix(), [add, setAdd] = useAsked('add'), [out, setOut] = useAsked('withdraw'), t = data!.totals, account = data!.account.address;
  return (
    <>
      <div className="head"><h1 className="d d2">Money</h1><Halves at="usdc" /></div>
      <dl className="reads"><div><dt>In the account</dt><dd>{formatCents(t.inAccount)}</dd></div><div><dt>Free to withdraw</dt><dd>{formatCents(t.free)}</dd></div></dl>
      <div className="row" style={{ margin: '26px 0' }}><button type="button" className="btn blue" onClick={() => setAdd(true)}>Add USDC</button><button type="button" className="btn quiet" onClick={() => setOut(true)} disabled={t.free === '0'}>Withdraw</button></div>
      <section className="block" aria-labelledby="hist"><h2 id="hist" className="d d3" style={{ marginBottom: 12 }}>History</h2><History types="deposit,conversion,withdrawal,allocation" /></section>
      <Fold title="Send from another wallet or exchange"><p style={{ marginBottom: 14, maxWidth: '40em' }}>Send USDC on {NETWORK.name} to this address. Do not send anything else.</p><div className="row"><code className="m addr">{account}</code><Copy text={account} label="Copy address" /></div></Fold>
      <Fold title="Tokenized stocks"><p style={{ marginBottom: 14, maxWidth: '40em' }}>Selling stock tokens for USDC is built and not switched on yet. These are the only two it will accept, matched by address.</p><dl className="stocks">{STOCKS.map((x) => <div key={x.symbol}><dt>{x.symbol}</dt><dd className="m">{x.address}</dd></div>)}</dl></Fold>
      {add && <AddMoney usdc={health.contracts?.usdc} wallet={wallet} account={account} onClose={() => setAdd(false)} />}
      {out && <Withdraw onClose={() => setOut(false)} />}
    </>
  );
}

function AddMoney({ usdc, wallet, account, onClose }: { usdc: Address; wallet?: Address; account: Address; onClose(): void }) {
  const { tx } = useRovix(), { busy, error, run } = useAction(), [v, set] = useState(''), [have, setHave] = useState<bigint>(), n = parseUsd(v);
  useEffect(() => { if (wallet && usdc) chainReader().readContract({ address: usdc, abi: erc20, functionName: 'balanceOf', args: [wallet] }).then(setHave).catch(() => {}); }, [wallet, usdc]);
  return <Dialog title="Add USDC" onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run('Confirm in your wallet', () => tx({ address: usdc, abi: erc20, functionName: 'transfer', args: [account, n!] }), `${usd(n!)} added`)) onClose(); }}>
    <Money label="Amount" value={v} set={set} max={have} hint={!wallet ? 'Connect your wallet to send from here.' : have === undefined ? 'Reading your wallet balance.' : have === 0n ? `Your wallet has no USDC on ${NETWORK.name}.` : 'Sent from your wallet to your Rovix account.'} />
    {have === 0n && NETWORK.id === 84532 && <p style={{ marginTop: 8 }}><a href="https://faucet.circle.com" target="_blank" rel="noreferrer">Get free test USDC from Circle</a></p>}
    {error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !n || (have !== undefined && n > have)}><Busy on={busy} busy="Confirm in your wallet">Add {n ? usd(n) : 'USDC'}</Busy></button></div></form></Dialog>;
}
function Withdraw({ onClose }: { onClose(): void }) {
  const { data, tx } = useRovix(), { busy, error, run } = useAction(), [v, set] = useState(''), [to, setTo] = useState<string>(data!.account.owner), n = parseUsd(v), max = BigInt(data!.totals.free), ok = isAddress(to, { strict: false }), self = ok && to.toLowerCase() === data!.account.address.toLowerCase();
  return <Dialog title="Withdraw USDC" onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run('Confirm in your wallet', () => tx({ address: data!.account.address, abi: RovixAccountAbi, functionName: 'withdraw', args: [getAddress(to), n!] }), `${usd(n!)} withdrawn`)) onClose(); }}>
    <Money label="Amount" value={v} set={set} max={max} /><Field label="To" hint={`On ${NETWORK.name}. This cannot be undone.`} error={!ok ? 'That is not an address.' : self ? 'That is this same account.' : undefined}>{(p) => <input {...p} className="m" spellCheck={false} value={to} onChange={(e) => setTo(e.target.value.trim())} />}</Field>
    {error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !n || n > max || !ok || self}><Busy on={busy} busy="Confirm in your wallet">Withdraw {n ? usd(n) : ''}</Busy></button></div></form></Dialog>;
}
