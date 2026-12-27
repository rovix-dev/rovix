'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { formatUsd } from '@/lib/money';
import { NETWORKS } from '@/lib/network';

/** One public agent: its number in the ERC-8004 registry and its statements, newest first. */
export function AgentRecord({ id }: { id: string }) {
  const [d, set] = useState<any>(), [gone, setGone] = useState(false);
  useEffect(() => { fetch(`/api/v1/identities/${encodeURIComponent(id)}/record`).then(async (r) => (r.ok ? set(await r.json()) : setGone(true))).catch(() => setGone(true)); }, [id]);
  if (gone) return <header className="page-top"><h1 className="d d1">No public agent here</h1><p className="lede">Its owner may not have made it public. <Link className="link" href="/analytics">See the whole record</Link></p></header>;
  const explorer = NETWORKS[8453].explorer, a = d?.agent, day = (x: string) => new Date(`${x}T12:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  return <>
    <header className="page-top"><h1 className="d d1">{a?.name ?? <span className="skel" />}</h1>{a?.purpose && <p className="lede">{a.purpose}</p>}{a && <p className="lede">Agent {a.number} in <a className="link" href={`${explorer}/nft/${a.registry}/${a.number}`} target="_blank" rel="noreferrer">ERC-8004 on Base</a></p>}</header>
    <section className="sec paper split" aria-labelledby="days"><div><h2 id="days" className="d d2">Daily statements</h2><p className="lede" style={{ marginTop: 18 }}>Written by Rovix from sealed receipts. The agent&rsquo;s owner cannot edit them.</p></div>
      {!d ? <span className="skel" /> : !d.statements.length ? <p className="lede">None yet. The first comes the day after this agent is next used.</p> : <div className="scroll" tabIndex={0}><table className="rows"><thead><tr><th scope="col">Day</th><th scope="col" className="num">AI calls</th><th scope="col" className="num">Payments</th><th scope="col" className="num">Spent</th><th scope="col" className="num">On Base</th></tr></thead><tbody>
        {d.statements.map((s: any) => <tr key={s.id}><th scope="row"><a href={`/api/v1/statements/${s.id}`}>{day(s.day)}</a></th><td className="num">{s.aiCalls}</td><td className="num">{s.payments}</td><td className="num">{formatUsd(BigInt(s.paid) + BigInt(s.spentOnAi))}</td><td className="num">{s.txHash ? <a href={`${explorer}/tx/${s.txHash}`} target="_blank" rel="noreferrer">Open</a> : 'Posting'}</td></tr>)}
      </tbody></table></div>}
    </section>
  </>;
}
