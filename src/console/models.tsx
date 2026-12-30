'use client';
import Link from 'next/link';
import { useState } from 'react';
import { call, useAction, useLoad, useRovix, type Agent } from './state';
import { Busy, Copy, Dialog, Empty, Skeleton, usd, when } from './ui';

interface Call { id: string; agentName: string; model: string; asked: string; inputTokens: number; outputTokens: number; price: string; receiptId: string | null; collected: boolean; fromStock: boolean; createdAt: string }
export function CallTable({ agent = '', limit = 50 }: { agent?: string; limit?: number }) {
  const { data, error } = useLoad<{ calls: Call[] }>(`/ai/calls?limit=${limit}&agent=${agent}`), [open, setOpen] = useState<Call | null>(null);
  if (error && !data) return <p className="err" role="alert">{error}</p>;
  if (!data) return <Skeleton rows={5} />;
  if (!data.calls.length) return <Empty title="No AI calls yet"><p>They appear here as your agents use models. <Link href="/docs/models">See how</Link></p></Empty>;
  return <><ul className="pays">{data.calls.map((c) => <li key={c.id}><button type="button" onClick={() => setOpen(c)}><span className="pay-who"><b>{c.model}</b><span>{agent ? when(c.createdAt) : `${c.agentName}, ${when(c.createdAt)}`}</span></span><span className="m pay-amt">{usd(c.price)}</span></button></li>)}</ul>
    {open && <Dialog title={open.model} onClose={() => setOpen(null)} wide><table className="rows"><tbody>{([['Price', open.collected ? usd(open.price) : `${usd(open.price)}, never charged`], ['Agent', open.agentName], ['When', when(open.createdAt)], open.fromStock && ['Paid from', 'A stock you hold'], open.asked !== open.model && ['Chosen by', open.asked], ['Words in', `${open.inputTokens.toLocaleString()} tokens`], ['Words out', `${open.outputTokens.toLocaleString()} tokens`], open.receiptId && ['Receipt', <Link key="r" href={`/receipt/${open.receiptId}`}>Open receipt</Link>]].filter(Boolean) as [string, React.ReactNode][]).map(([k, v]) => <tr key={k}><th scope="row">{k}</th><td>{v}</td></tr>)}</tbody></table><p className="hint" style={{ marginTop: 14 }}>We do not keep what was asked or answered.</p></Dialog>}</>;
}

export const aiSetup = (key: string) => `OPENAI_BASE_URL=${typeof location === 'undefined' ? '' : location.origin}/v1\nOPENAI_API_KEY=${key}`;
/** A new AI key for an agent. The last one stops working. */
export function AiKey({ a, onClose }: { a: Agent; onClose(): void }) {
  const { refresh } = useRovix(), { busy, error, run } = useAction(), [key, setKey] = useState('');
  const make = () => run('Making it', async () => { setKey((await call<{ key: string }>('POST', `/agents/${a.id}/ai-key`, {})).key); await refresh(); });
  return <Dialog title={`AI key for ${a.name}`} onClose={onClose}>
    {!key ? <><p>One key for over 100 open models, in any tool made for OpenAI. It spends this agent&rsquo;s money and nothing else.</p>{a.aiKey && <p style={{ marginTop: 10 }}>The key ending in <b className="m">{a.aiKey}</b> stops working when you make a new one.</p>}{error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button type="button" className="btn blue" disabled={!!busy} onClick={() => void make()}><Busy on={busy} busy="Making it">{a.aiKey ? 'Make a new key' : 'Make its key'}</Busy></button></div></>
      : <><p>Paste this where your agent runs. Use the model name <code className="m">rovix/auto</code> and Rovix picks the cheapest one that fits.</p><pre className="code" tabIndex={0} aria-label="AI setup">{aiSetup(key)}</pre><p className="hint">Treat it like a password. It is shown once.</p><div className="row end-row"><Copy text={aiSetup(key)} label="Copy" main /><button type="button" className="btn quiet" onClick={onClose}>Done</button></div></>}
  </Dialog>;
}
