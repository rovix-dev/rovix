'use client';
import { useEffect, useState } from 'react';
import { parseAbi } from 'viem';
import { RovixAccountAbi } from '@contracts/abi';
import { formatUsd, parseUsd } from '@/lib/money';
import { call, useAction, useRovix, type Agent } from './state';
import { chainReader, explain } from './signing';
import { NETWORK } from './wallet';
import { Busy, Copy, Dialog, Money, usd } from './ui';

export const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)']);
const plain = (v: bigint) => formatUsd(v, { symbol: false }).replace(/,/g, '').replace(/\.00$/, '');

/** USDC in the owner's wallet. It is public, so it can be read without connecting anything. */
export function useWalletUsdc(): bigint | undefined {
  const { data, health, version } = useRovix(), usdc = health.contracts?.usdc, owner = data!.account.owner, [have, setHave] = useState<bigint>();
  useEffect(() => { if (usdc) chainReader().readContract({ address: usdc, abi: erc20, functionName: 'balanceOf', args: [owner] }).then(setHave).catch(() => {}); }, [usdc, owner, version]);
  return have;
}

/** What an agent has in its own wallet: what was left after paying for x402 calls. */
export function useChange(signer: string | undefined): bigint {
  const { health, version } = useRovix(), usdc = health.contracts?.usdc, [have, setHave] = useState(0n);
  useEffect(() => { if (usdc && signer) chainReader().readContract({ address: usdc, abi: erc20, functionName: 'balanceOf', args: [signer as `0x${string}`] }).then(setHave).catch(() => {}); }, [usdc, signer, version]);
  return have;
}

/**
 * Money for an agent, from the account first and the owner's wallet for the rest, so
 * nobody has to add USDC on one page and hand it out on another.
 */
export function useFunds(had = 0n) {
  const { data, health, tx } = useRovix(), wallet = useWalletUsdc(), [step, setStep] = useState('Confirm in your wallet');
  const here = BigInt(data!.totals.free) + had, max = wallet === undefined ? undefined : here + wallet, short = (n: bigint | null) => (n !== null && n > here ? n - here : 0n);
  const hint = (n: bigint | null) => (max !== undefined && n !== null && n > max ? undefined : short(n) ? `${usd(short(n))} of this comes from your wallet, so you confirm twice.` : here > 0n ? `You have ${usd(here)} in your account${wallet ? ` and ${usd(wallet)} in your wallet` : ''}.` : wallet ? `You have ${usd(wallet)} in your wallet.` : 'Take it back whenever you like.');
  const pay = async (n: bigint, last: { functionName: string; args: readonly unknown[] }, name: string) => {
    const more = short(n), account = data!.account.address;
    if (more) { setStep('Confirm 1 of 2: add the money'); await tx({ address: health.contracts.usdc, abi: erc20, functionName: 'transfer', args: [account, more] }); setStep(`Confirm 2 of 2: ${name}`); } else setStep('Confirm in your wallet');
    try { await tx({ address: account, abi: RovixAccountAbi, ...last, patient: more > 0n }); } catch (e) {
      const why = explain(e); throw new Error(more && why.startsWith('You declined') ? `The ${usd(more)} is safe in your account. Press again to finish.` : why);
    }
  };
  return { max, quick: here > 0n ? here : wallet ?? 0n, hint, pay, step };
}

/** AI is used first and charged a little later. Before money leaves an agent, what is worth charging is charged. It is a courtesy: if it is slow or fails, the money still moves. */
export const settleAi = (agents: Agent[]) => (agents.some((a) => BigInt(a.reserved) >= 10_000n) ? Promise.race([call('POST', '/ai/settle').catch(() => {}), new Promise((ok) => setTimeout(ok, 15_000))]) : Promise.resolve());

/** Below this an agent could not make a single useful payment. */
export const LEAST = 1_000_000n;

/** Nothing here and nothing in the wallet. The page keeps looking, so the money shows up by itself. */
export function SendHere() {
  const { data } = useRovix(), account = data!.account.address;
  return <><p className="hint" style={{ margin: '18px 0 8px' }}>Your account address on {NETWORK.name}</p><div className="row"><code className="m addr">{account}</code><Copy text={account} label="Copy address" main /></div><p className="hint" style={{ marginTop: 14 }}>Send only USDC on {NETWORK.name}. It shows here within a minute of arriving.</p></>;
}

export function GiveMoney({ a, onClose }: { a: Agent; onClose(): void }) {
  const had = BigInt(a.allocated), { max, quick, hint, pay, step } = useFunds(had), { busy, error, run } = useAction(), [v, set] = useState(had ? plain(had) : ''), n = parseUsd(v);
  if (max === 0n) return <Dialog title={`Money for ${a.name}`} onClose={onClose}><p>You have no USDC yet. Send some to your account from any wallet or exchange.</p><SendHere /></Dialog>;
  return <Dialog title={`Money for ${a.name}`} onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run('go', async () => { if (n! < had) await settleAi([a]); await pay(n!, { functionName: 'setAllocation', args: [BigInt(a.number), n!] }, 'give it'); }, `${a.name} can use ${usd(n!)}`)) onClose(); }}>
    <Money label="Money it can use" value={v} set={set} max={max} quick={quick} hint={had && n !== null && n < had ? `${usd(had - n)} goes back to your account. A payment in progress may fail.` : <>{hint(n)}{n !== null && n > BigInt(a.limits.daily) && ` Its limit is ${usd(a.limits.daily)} a day. You can change that on its page.`}</>} />{error && <p className="err" role="alert">{error}</p>}
    <div className="row end-row"><button className="btn blue" disabled={!!busy || n === null || (max !== undefined && n > max) || n === had}><Busy on={busy && step} busy={step}>Give it {n !== null ? usd(n) : 'money'}</Busy></button></div></form></Dialog>;
}
