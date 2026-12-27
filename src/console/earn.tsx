'use client';
import { useState } from 'react';
import { parseAbi, type Address } from 'viem';
import { RovixEarnAbi } from '@contracts/abi';
import { formatCents, parseUsd } from '@/lib/money';
import { useAction, useLoad, useRovix } from './state';
import { chainReader } from './signing';
import { useWalletUsdc } from './funds';
import { Busy, Dialog, Fold, Money, usd } from './ui';

interface Earn { open: boolean; contract: Address; vault: Address; deposited: string; worth: string; earned: string; spent: string; ai: boolean; apy: number | null }
const approve = parseAbi(['function approve(address,uint256) returns (bool)', 'function allowance(address,address) view returns (uint256)']);
const about = (v: string) => (v !== '0' && BigInt(v) < 10_000n ? 'Under a cent' : formatCents(v));
const Risk = () => <p style={{ marginTop: 14 }}>Your USDC is lent out through the Gauntlet USDC Prime vault on Morpho. The rate changes daily. If borrowers fail, you can lose money, and nobody insures it.</p>;

/** USDC that earns while it waits. Folded away until there is some. */
export function EarnSection() {
  const { health, data } = useRovix(), { data: e } = useLoad<Earn>(health.earn ? '/earn' : null), [open, setOpen] = useState<'add' | 'out' | null>(null), { busy, run } = useAction(), { tx } = useRovix();
  if (!e?.open) return null;
  const has = e.worth !== '0', lost = BigInt(e.worth) < BigInt(e.deposited) - 10n, rate = e.apy !== null && <>It paid about {(e.apy * 100).toFixed(1)}% a year over the last 30 days.</>;
  return <>
    {has ? <section className="block" aria-labelledby="earn"><h2 id="earn" className="d d3" style={{ marginBottom: 12 }}>Earning</h2><table className="rows acts"><tbody>
      <tr><th scope="row">Put in</th><td>{usd(e.deposited)}{lost && `, now worth ${formatCents(e.worth)}`}</td><td><div className="row"><button type="button" className="btn small quiet" onClick={() => setOpen('add')}>Add</button><button type="button" className="btn small quiet" onClick={() => setOpen('out')}>Take out</button></div></td></tr>
      <tr><th scope="row">Earned</th><td>{about(e.earned)} left{e.spent !== '0' && `. ${about(e.spent)} spent on AI.`}</td><td /></tr>
      <tr><th scope="row">Pays for AI</th><td>{e.ai ? 'Yes, before your agents use their own money.' : 'No. It stays with your deposit.'}</td><td><button type="button" className="btn small quiet" disabled={!!busy} onClick={() => run('go', () => tx({ address: e.contract, abi: RovixEarnAbi, functionName: 'setAi', args: [!e.ai] }), e.ai ? 'Earnings stay with your deposit' : 'Earnings pay for AI')}><Busy on={busy && 'Confirm in your wallet'} busy="Confirm in your wallet">{e.ai ? 'Turn off' : 'Turn on'}</Busy></button></td></tr>
    </tbody></table></section>
      : <Fold title="Let idle USDC pay for AI"><p style={{ marginBottom: 14, maxWidth: '40em' }}>Lend USDC you are not using. What it earns pays for your agents&rsquo; AI, and you can take your deposit out when you like. {rate} {!health.models && 'AI models are not open yet, so until then what it earns adds up and is yours to take out.'}</p><button type="button" className="btn blue" onClick={() => setOpen('add')}>Start earning</button></Fold>}
    {open === 'add' && <Put e={e} owner={data!.account.owner} onClose={() => setOpen(null)} />}
    {open === 'out' && <TakeOut e={e} owner={data!.account.owner} onClose={() => setOpen(null)} />}
  </>;
}

function Put({ e, owner, onClose }: { e: Earn; owner: Address; onClose(): void }) {
  const { tx, health } = useRovix(), { busy, error, run } = useAction(), have = useWalletUsdc(), [v, set] = useState(''), [step, setStep] = useState(''), n = parseUsd(v), usdc = health.contracts.usdc as Address;
  if (have === 0n) return <Dialog title="Start earning" onClose={onClose}><p>Your wallet has no USDC. Send some to it, or withdraw some from your account first.</p></Dialog>;
  const go = async () => {
    const allowed = await chainReader().readContract({ address: usdc, abi: approve, functionName: 'allowance', args: [owner, e.contract] }).catch(() => 0n);
    if (allowed < n!) { setStep('Confirm 1 of 2: allow it'); await tx({ address: usdc, abi: approve, functionName: 'approve', args: [e.contract, n!] }); setStep('Confirm 2 of 2: put it in'); } else setStep('Confirm in your wallet');
    await tx({ address: e.contract, abi: RovixEarnAbi, functionName: 'deposit', args: [n!], patient: true });
  };
  return <Dialog title="Start earning" onClose={onClose}><form onSubmit={async (x) => { x.preventDefault(); if (await run('go', go, `${usd(n!)} is earning`)) onClose(); }}>
    <Money label="Amount" value={v} set={set} max={have} hint="From your wallet, not from what your agents can spend." /><Risk />
    {error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !n || (have !== undefined && n > have)}><Busy on={busy && step} busy={step}>Lend {n ? usd(n) : 'USDC'}</Busy></button></div></form></Dialog>;
}
function TakeOut({ e, owner, onClose }: { e: Earn; owner: Address; onClose(): void }) {
  const { tx } = useRovix(), { busy, error, run } = useAction(), max = BigInt(e.worth), [v, set] = useState(''), n = parseUsd(v), all = !!n && n >= max - 10_000n;
  return <Dialog title="Take out" onClose={onClose}><form onSubmit={async (x) => { x.preventDefault(); if (await run('go', () => tx(all ? { address: e.contract, abi: RovixEarnAbi, functionName: 'withdrawAll', args: [owner] } : { address: e.contract, abi: RovixEarnAbi, functionName: 'withdraw', args: [n!, owner] }), all ? 'All of it is back in your wallet' : `${usd(n!)} is back in your wallet`)) onClose(); }}>
    <Money label="Amount" value={v} set={set} max={max} quick={(max / 10_000n) * 10_000n} hint={all ? 'Everything, with what it earned.' : 'Goes to your wallet. Your deposit comes out before what it earned.'} />
    <Fold title="It will not go through?"><p style={{ marginBottom: 14 }}>On a rare day most of the money can be out on loan. You can wait, or leave with your share of the vault and redeem it at Morpho later.</p><button type="button" className="btn small quiet" disabled={!!busy} onClick={async () => { if (await run('share', () => tx({ address: e.contract, abi: RovixEarnAbi, functionName: 'takeShares', args: [owner] }), 'Your vault shares are in your wallet')) onClose(); }}><Busy on={busy === 'share' ? 'Confirm in your wallet' : null} busy="Confirm in your wallet">Take my share instead</Busy></button></Fold>
    {error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !n || n > max}><Busy on={busy === 'go' ? 'Confirm in your wallet' : null} busy="Confirm in your wallet">Take out {n ? usd(n) : ''}</Busy></button></div></form></Dialog>;
}
