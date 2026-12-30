'use client';
import Link from 'next/link';
import { useState } from 'react';
import { encodeFunctionData, getAddress, isAddress, type Address } from 'viem';
import { RovixAccountAbi } from '@contracts/abi';
import { formatCents, parseUsd } from '@/lib/money';
import { call, useAction, useLoad, useRovix, type Account, type Agent } from './state';
import { erc20, SendHere, settleAi, useWalletUsdc } from './funds';
import { NETWORK } from './wallet';
import { EarnSection } from './earn';
import { StockSection } from './stocks';
import { Busy, Copy, Dialog, Field, Fold, Halves, Money, Skeleton, usd, useAsked, when } from './ui';

interface Entry { id: string; type: string; agentName: string | null; amount: string; received: string | null; fee: string; counterparty: string | null; txHash: string | null; createdAt: string }
const NAMES: Record<string, string> = { deposit: 'Deposit', withdrawal: 'Withdrawal', allocation: 'To agent', credit_issue: 'Bought credits', credit_redemption: 'Credits to USDC', credit_allocation: 'Credits to agent', credit_release: 'Credits back' };

export function History({ types }: { types: string }) {
  const { data: d } = useRovix(), from = (e: Entry) => d!.agents.find((a) => a.signer.toLowerCase() === e.counterparty?.toLowerCase())?.name;
  const { data, error } = useLoad<{ entries: Entry[] }>(`/account/money?type=${types}`), [all, setAll] = useState(false);
  if (error && !data) return <p className="err" role="alert">{error}</p>;
  if (!data) return <Skeleton />;
  if (!data.entries.length) return <p className="lede">Nothing here yet.</p>;
  const rows = all ? data.entries : data.entries.slice(0, 6), out = (e: Entry) => e.type === 'withdrawal'; // Money with an agent is still in the account, so only a withdrawal takes something off.
  return <><table className="rows hist"><thead className="sr"><tr><th>What</th><th>When</th><th>Amount</th></tr></thead><tbody>{rows.map((e) => <tr key={e.id}><th scope="row">{e.type === 'allocation' && e.agentName ? `${e.amount[0] === '-' ? 'Back from' : 'To'} ${e.agentName}` : e.type === 'deposit' && from(e) ? `Left over from ${from(e)}` : NAMES[e.type]}{e.type !== 'allocation' && e.agentName && `, ${e.agentName}`}{e.received && <span className="hint"> ({usd(e.received)} received)</span>}</th><td>{e.txHash && NETWORK.explorer ? <a href={`${NETWORK.explorer}/tx/${e.txHash}`} target="_blank" rel="noreferrer">{when(e.createdAt)}</a> : when(e.createdAt)}</td><td className="num">{out(e) ? '-' : ''}{usd(e.amount.replace('-', ''))}</td></tr>)}</tbody></table>{data.entries.length > 6 && !all && <button type="button" className="link" style={{ marginTop: 14 }} onClick={() => setAll(true)}>Show all {data.entries.length}</button>}</>;
}

export function MoneyPage() {
  const { data, health } = useRovix(), [add, setAdd] = useAsked('add'), [out, setOut] = useAsked('withdraw'), t = data!.totals, account = data!.account.address;
  return (
    <>
      <div className="head"><h1 className="d d2">Money</h1>{(t.creditsFree !== '0' || t.creditsWithAgents !== '0') && <Halves at="usdc" />}</div>
      <dl className="reads"><div><dt>In the account</dt><dd>{formatCents(t.inAccount)}</dd></div><div><dt>Not with agents</dt><dd>{formatCents(t.free)}</dd></div></dl>
      <div className="row" style={{ margin: '26px 0' }}><button type="button" className="btn blue" onClick={() => setAdd(true)}>Add USDC</button><button type="button" className="btn quiet" onClick={() => setOut(true)} disabled={t.free === '0' && t.withAgents === '0'}>Withdraw</button></div>
      <StockSection />
      <section className="block" aria-labelledby="hist"><h2 id="hist" className="d d3" style={{ marginBottom: 12 }}>History</h2><History types="deposit,withdrawal,allocation" /></section>
      <EarnSection />
      <Fold title="Your account address"><p style={{ marginBottom: 14, maxWidth: '40em' }}>Send only USDC on {NETWORK.name} here.</p><div className="row"><code className="m addr">{account}</code><Copy text={account} label="Copy address" /></div></Fold>
      {t.creditsFree === '0' && t.creditsWithAgents === '0' && <p style={{ marginTop: 28 }}><Link className="link" href="/app/credits">Paying less than 5 cents at a time?</Link></p>}
      {add && <AddMoney usdc={health.contracts?.usdc} account={account} onClose={() => setAdd(false)} />}
      {out && <Withdraw onClose={() => setOut(false)} />}
    </>
  );
}

function AddMoney({ usdc, account, onClose }: { usdc: Address; account: Address; onClose(): void }) {
  const { tx } = useRovix(), { busy, error, run } = useAction(), [v, set] = useState(''), have = useWalletUsdc(), n = parseUsd(v);
  if (have === 0n) return <Dialog title="Add USDC" onClose={onClose}><p>Your wallet has no USDC on {NETWORK.name}. Send some to your account from any wallet or exchange.</p><SendHere />{NETWORK.id === 84532 && <p style={{ marginTop: 14 }}><a href="https://faucet.circle.com" target="_blank" rel="noreferrer">Get free test USDC from Circle</a></p>}</Dialog>;
  return <Dialog title="Add USDC" onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run('Confirm in your wallet', () => tx({ address: usdc, abi: erc20, functionName: 'transfer', args: [account, n!] }), `${usd(n!)} added`)) onClose(); }}>
    <Money label="Amount" value={v} set={set} max={have} hint={have === undefined ? 'Reading your wallet balance.' : 'Sent from your wallet to your Rovix account.'} />
    {error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !n || (have !== undefined && n > have)}><Busy on={busy} busy="Confirm in your wallet">Add {n ? usd(n) : 'USDC'}</Busy></button></div></form></Dialog>;
}
/** Which agents give money back so that `need` can leave, the ones with most first. What an agent is paying right now stays with it. */
export function takeBack(agents: Agent[], need: bigint) {
  const out: { a: Agent; take: bigint }[] = [];
  for (const a of [...agents].sort((x, y) => (BigInt(y.available) > BigInt(x.available) ? 1 : -1))) { if (need <= 0n) break; const have = BigInt(a.available), take = have < need ? have : need; if (take > 0n) { out.push({ a, take }); need -= take; } }
  return out;
}
function Withdraw({ onClose }: { onClose(): void }) {
  const { data, tx } = useRovix(), { busy, error, run } = useAction(), [v, set] = useState(''), [to, setTo] = useState<string>(data!.account.owner), n = parseUsd(v), free = BigInt(data!.totals.free), max = free + BigInt(data!.totals.withAgents), ok = isAddress(to, { strict: false }), self = ok && to.toLowerCase() === data!.account.address.toLowerCase();
  const from = n && n <= max ? takeBack(data!.agents, n - free) : [], account = { address: data!.account.address, abi: RovixAccountAbi };
  const send = async () => {
    if (!from.length) return tx({ ...account, functionName: 'withdraw', args: [getAddress(to), n!] });
    // Taken back and sent out together, in one transaction, so one press does both or neither. Read again first, because agents spend.
    await settleAi(from.map((x) => x.a)); const now = await call<Account>('GET', '/account'), back = takeBack(now.agents, n! - BigInt(now.totals.free)), enc = (functionName: any, args: any) => encodeFunctionData({ abi: RovixAccountAbi, functionName, args });
    if (back.reduce((s, x) => s + x.take, BigInt(now.totals.free)) < n!) throw new Error('Your agents have spent some of this since you opened the page. Check the amount and try again.');
    return tx({ ...account, functionName: 'multicall', args: [[...back.map((x) => enc('setAllocation', [BigInt(x.a.number), BigInt(x.a.allocated) - x.take])), enc('withdraw', [getAddress(to), n!])]] });
  };
  return <Dialog title="Withdraw USDC" onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run('Confirm in your wallet', send, `${usd(n!)} withdrawn`)) onClose(); }}>
    <Money label="Amount" value={v} set={set} max={max} hint={from.length ? `Includes ${from.map((x) => `${usd(x.take)} from ${x.a.name}`).join(', ')}. You confirm once.` : undefined} /><Field label="To" hint={`On ${NETWORK.name}. This cannot be undone.`} error={!ok ? 'That is not an address.' : self ? 'That is this same account.' : undefined}>{(p) => <input {...p} className="m" spellCheck={false} value={to} onChange={(e) => setTo(e.target.value.trim())} />}</Field>
    {error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !n || n > max || !ok || self}><Busy on={busy} busy="Confirm in your wallet">Withdraw {n ? usd(n) : ''}</Busy></button></div></form></Dialog>;
}
