'use client';
import { useEffect, useState } from 'react';
import { getAddress, isAddress, parseAbi, type Address } from 'viem';
import { RovixAccountAbi } from '@contracts/abi';
import { parseUsd } from '@/lib/money';
import { STOCKS } from '@/lib/network';
import { useAction, useLoad, useRovix } from './state';
import { NETWORK, chainReader } from './wallet';
import { Addr, Busy, Copy, Dialog, Field, Money, Skeleton, usd, when } from './ui';

export const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)']);
interface Entry { id: string; type: string; agentName: string | null; amount: string; received: string | null; fee: string; counterparty: string | null; txHash: string | null; createdAt: string }
const NAMES: Record<string, string> = { deposit: 'Deposit', conversion: 'Stock sold', withdrawal: 'Withdrawal', allocation: 'Set aside', credit_issue: 'Bought credits', credit_redemption: 'Redeemed credits', credit_allocation: 'Credits to agent', credit_release: 'Credits back' };

export function History({ types }: { types: string }) {
  const { data, error } = useLoad<{ entries: Entry[] }>(`/account/money?type=${types}`);
  if (error && !data) return <p className="err" role="alert">{error}</p>;
  if (!data) return <Skeleton />;
  if (!data.entries.length) return <p className="lede">Nothing here yet.</p>;
  const out = (e: Entry) => e.type === 'withdrawal' || (e.type === 'allocation' && e.amount[0] === '-');
  return <div className="scroll" tabIndex={0}><table className="rows hist"><thead className="sr"><tr><th>What</th><th>When</th><th>Transaction</th><th>Amount</th></tr></thead><tbody>{data.entries.map((e) => <tr key={e.id}><th scope="row">{e.type === 'allocation' && e.amount[0] === '-' ? 'Freed up' : NAMES[e.type]}{e.agentName && `, ${e.agentName}`}{e.received && <span className="hint"> ({usd(e.received)} received)</span>}</th><td className="m">{when(e.createdAt)}</td><td>{e.txHash && <Addr value={e.txHash} kind="tx" />}</td><td className="num">{out(e) ? '-' : ''}{usd(e.amount.replace('-', ''))}</td></tr>)}</tbody></table></div>;
}

export function MoneyPage() {
  const { data, health, wallet } = useRovix(), [open, setOpen] = useState<'add' | 'out' | null>(null), t = data!.totals, account = data!.account.address;
  return (
    <>
      <div className="head"><h1 className="d d2">Money</h1></div>
      <dl className="reads"><div><dt>In the account</dt><dd>{usd(t.inAccount)}</dd></div><div><dt>Free to withdraw</dt><dd>{usd(t.free)}</dd></div><div><dt>Put in, all time</dt><dd>{usd(t.funded)}</dd></div><div><dt>Taken out, all time</dt><dd>{usd(t.withdrawn)}</dd></div></dl>
      <div className="row" style={{ margin: '26px 0' }}><button type="button" className="btn blue" onClick={() => setOpen('add')}>Add USDC</button><button type="button" className="btn quiet" onClick={() => setOpen('out')} disabled={t.free === '0'}>Withdraw</button></div>
      <section className="block" aria-labelledby="where"><h2 id="where" className="d d3">Account address</h2><p style={{ margin: '10px 0 14px' }}>Send USDC on {NETWORK.name} here from any wallet. It shows up once the network confirms it. Do not send anything else.</p><div className="row"><code className="m addr">{account}</code><Copy text={account} label="Copy address" /></div></section>
      <section className="block" aria-labelledby="stocks"><h2 id="stocks" className="d d3">Tokenized stocks</h2><p style={{ margin: '10px 0 14px', maxWidth: '44em' }}>Selling stock tokens for USDC is built but not switched on. The tokens exist only on Base mainnet{NETWORK.id === 8453 ? ', and this deployment has no conversion contract yet' : `, and this is ${NETWORK.name}`}.</p>
        <div className="scroll" tabIndex={0}><table className="rows"><thead><tr><th scope="col">Token</th><th scope="col">Address on Base</th><th scope="col">Status</th></tr></thead><tbody>{STOCKS.map((s) => <tr key={s.symbol}><th scope="row">{s.symbol}</th><td className="m">{s.address}</td><td>Waiting for mainnet</td></tr>)}</tbody></table></div></section>
      <section className="block" aria-labelledby="hist"><h2 id="hist" className="d d3" style={{ marginBottom: 12 }}>History</h2><History types="deposit,conversion,withdrawal,allocation" /></section>
      {open === 'add' && <AddMoney usdc={health.contracts?.usdc} wallet={wallet} account={account} onClose={() => setOpen(null)} />}
      {open === 'out' && <Withdraw onClose={() => setOpen(null)} />}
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
