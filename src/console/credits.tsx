'use client';
import { useState } from 'react';
import { RovixAccountAbi } from '@contracts/abi';
import { feeFor, parseUsd } from '@/lib/money';
import { useAction, useLoad, useRovix, type Agent } from './state';
import { History } from './money';
import { Busy, Dialog, Field, Fold, Halves, Money, usd, when } from './ui';

export function Credits() {
  const { data } = useRovix(), t = data!.totals, [open, setOpen] = useState<'buy' | 'redeem' | 'give' | Agent | null>(null), { busy, run } = useAction(), { tx } = useRovix();
  const { data: pub } = useLoad<any>('/transparency'), holders = data!.agents.filter((a) => a.credits !== '0' || a.creditRelease), live = data!.agents.filter((a) => a.status !== 'disabled');
  return (
    <>
      <div className="head"><h1 className="d d2">Money</h1><Halves at="credits" /></div>
      <p className="lede">Credits are for agents that make many tiny payments. One credit is one dollar, held one for one in USDC.</p>
      <dl className="reads"><div><dt>Free credits</dt><dd>{usd(t.creditsFree)}</dd></div><div><dt>With agents</dt><dd>{usd(t.creditsWithAgents)}</dd></div></dl>
      <div className="row" style={{ margin: '26px 0' }}><button type="button" className="btn blue" onClick={() => setOpen('buy')} disabled={t.free === '0'}>Buy credits</button><button type="button" className="btn quiet" onClick={() => setOpen('give')} disabled={t.creditsFree === '0' || !live.length}>Give to an agent</button><button type="button" className="btn quiet" onClick={() => setOpen('redeem')} disabled={t.creditsFree === '0'}>Redeem for USDC</button></div>
      {t.free === '0' && t.creditsFree === '0' && <p className="hint">You need free money in your account before you can buy credits.</p>}
      <section className="block" aria-labelledby="who"><h2 id="who" className="d d3">With agents</h2>
        {!holders.length ? <p className="lede" style={{ marginTop: 10 }}>No agent has credits yet.</p> : <div className="scroll" tabIndex={0}><table className="rows acts"><tbody>{holders.map((a) => { const ready = a.creditRelease && new Date(a.creditRelease.releaseAt) <= new Date(); return <tr key={a.id}><th scope="row">{a.name}</th><td>{usd(a.credits)}{a.creditRelease && <span className="hint"> {usd(a.creditRelease.amount)} {ready ? 'ready to come back' : `comes back ${when(a.creditRelease.releaseAt)}`}</span>}</td><td>{ready ? <button type="button" className="btn small blue" disabled={!!busy} onClick={() => run('Confirm in your wallet', () => tx({ address: data!.account.address, abi: RovixAccountAbi, functionName: 'completeCreditRelease', args: [a.signer] }), 'Credits are back in your account')}><Busy on={busy} busy="Confirm in your wallet">Finish taking back</Busy></button> : <button type="button" className="btn small quiet" onClick={() => setOpen(a)}>Take back</button>}</td></tr>; })}</tbody></table></div>}
      </section>
      <section className="block" aria-labelledby="hist"><h2 id="hist" className="d d3" style={{ marginBottom: 12 }}>History</h2><History types="credit_issue,credit_redemption,credit_allocation,credit_release" /></section>
      <Fold title="The reserve behind all credits"><dl className="reads" style={{ marginTop: 0 }}><div><dt>USDC held</dt><dd>{pub ? usd(pub.reserve.held) : <span className="skel" />}</dd></div><div><dt>Credits owed</dt><dd>{pub ? usd(pub.reserve.owed) : <span className="skel" />}</dd></div></dl></Fold>
      {open && <CreditForm kind={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function CreditForm({ kind, onClose }: { kind: 'buy' | 'redeem' | 'give' | Agent; onClose(): void }) {
  const { data, tx } = useRovix(), { busy, error, run } = useAction(), live = data!.agents.filter((a) => a.status !== 'disabled'), [v, set] = useState(''), [to, setTo] = useState(live[0]?.id), n = parseUsd(v), back = typeof kind === 'object', agent = live.find((a) => a.id === to);
  const max = BigInt(kind === 'buy' ? data!.totals.free : back ? kind.credits : data!.totals.creditsFree), fee = n ? feeFor(n, 200) : 0n;
  const [title, fn, args, done, action] = back ? [`Take credits back from ${kind.name}`, 'requestCreditRelease', [kind.signer, n], 'Notice given. The credits come back in 24 hours', 'Give 24 hours\u2019 notice'] as const
    : kind === 'buy' ? ['Buy credits', 'buyCredits', [n], 'Credits bought', 'Buy credits'] as const : kind === 'redeem' ? ['Redeem credits', 'redeemCredits', [n], 'USDC is back in your account', 'Redeem credits'] as const : ['Give credits to an agent', 'allocateCredits', [BigInt(agent?.number ?? 0), n], `${agent?.name} has the credits`, 'Give credits'] as const;
  return <Dialog title={title} onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run('Confirm in your wallet', () => tx({ address: data!.account.address, abi: RovixAccountAbi, functionName: fn, args }), done)) onClose(); }}>
    {kind === 'give' && <Field label="Agent">{(p) => <select {...p} value={to} onChange={(e) => setTo(e.target.value)}>{live.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>}</Field>}
    <Money label="Amount" value={v} set={set} max={max} hint={kind === 'buy' ? 'Paid from the free money in your account. One USDC buys one credit.' : back ? 'The agent can no longer spend these. Providers have 24 hours to collect what they are owed first.' : kind === 'give' ? 'For credits, this amount is the one limit the contract enforces. Give only what you could stand to lose.' : undefined} />
    {kind === 'redeem' && <table className="rows"><tbody><tr><th scope="row">Redemption fee, 2%</th><td className="num">{usd(fee)}</td></tr><tr><th scope="row">USDC you get</th><td className="num">{usd((n ?? 0n) - fee)}</td></tr></tbody></table>}
    {error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !n || n > max || (kind === 'give' && !agent)}><Busy on={busy} busy="Confirm in your wallet">{action}</Busy></button></div></form></Dialog>;
}
