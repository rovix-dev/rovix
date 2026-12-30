'use client';
import { stockWorth, useStocks } from './use-stocks';
import { useEffect, useRef, useState } from 'react';
import type { Address, Hex } from 'viem';
import type { Category } from '@/lib/policy';
import { packed } from '@/content/site';
import { call, useAction, useRovix, type Agent } from './state';
import { aiSetup } from './models';
import { Busy, Copy, Dialog } from './ui';

const origin = () => (typeof location === 'undefined' ? '' : location.origin);
const envOf = (account: string, id: string, key: string) => ({ ROVIX_ACCOUNT: account, ROVIX_AGENT_ID: id, ROVIX_AGENT_KEY: key, ROVIX_API_URL: origin() });
const asCode = (e: Record<string, string>) => Object.entries(e).map(([k, v]) => `${k}=${v}`).join('\n');
const asApp = (env: Record<string, string>) => JSON.stringify({ mcpServers: { rovix: { command: 'npx', args: ['-y', `${origin()}${packed('mcp')}`], env } } }, null, 2);

/**
 * A key just made for an agent. A phone can drop this page while its owner confirms in
 * another app, and people close windows, so it waits in this tab until its setup has been
 * taken, and no longer.
 */
export interface Fresh { /** Its owner has seen the setup once, so do not open it again by itself. */ closed?: boolean; signer: Address; key: Hex; name: string; purpose?: string; categories?: Category[] | null; /** Its key for AI models, where it may use them. */ ai?: string }
const SLOT = 'rovix-new-agent';
/** Agents that exist but are still being given a stock. Their setup waits for that. */
export const midway = new Set<string>();
export const kept = (): Fresh[] => { try { const v = JSON.parse(sessionStorage.getItem(SLOT) ?? '[]'); return Array.isArray(v) ? v : [v]; } catch { return []; } };
const put = (all: Fresh[]) => { try { if (all.length) sessionStorage.setItem(SLOT, JSON.stringify(all)); else sessionStorage.removeItem(SLOT); } catch {} };
export const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
export const drop = (signer: string) => put(kept().filter((x) => !same(x.signer, signer)));
export const keep = (f: Fresh) => put([...kept().filter((x) => !same(x.signer, f.signer)), f]);

/** Shown once an agent exists: hand it its setup, and see that it works. */
export function ConnectAgent({ a: was, fresh, onClose, onGive }: { a: Agent; fresh: Fresh; onClose(): void; onGive?(): void }) {
  const { data, refresh } = useRovix(), a = data!.agents.find((x) => x.id === was.id) ?? was, [taken, setTaken] = useState(false), { busy, error, run } = useAction(), [code, setCode] = useState(false), [tried, setTried] = useState(false);
  const { health } = useRovix(), stock = stockWorth(useStocks(), a).join(', '), nothing = a.available === '0' && !stock, [ai, setAi] = useState(fresh.ai), asked = useRef(false), wants = health.models && a.limits.models && !ai;
  useEffect(() => { if (!wants || asked.current) return; asked.current = true; call<{ key: string }>('POST', `/agents/${a.id}/ai-key`, {}).then((r) => { setAi(r.key); if (!taken) keep({ ...fresh, ai: r.key }); }).catch(() => {}); }, [wants, a.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const env = envOf(data!.account.address, a.number, fresh.key), text = code ? asCode(env) + (ai ? `\n${aiSetup(ai)}` : '') : asApp(env), done = () => { if (taken) drop(fresh.signer); else keep({ ...fresh, ai, closed: true }); onClose(); }, enough = BigInt(a.available) >= 51_000n && !a.limits.approvedPayeesOnly;
  const test = () => run('Paying', async () => {
    const { Rovix } = await import('../../packages/sdk/src');
    await new Rovix({ account: env.ROVIX_ACCOUNT, agentId: a.number, privateKey: fresh.key, apiUrl: origin() }).pay({ payee: data!.account.owner, amount: 50_000n }, { rail: 'account' });
    setTried(true); await refresh(true);
  }, 'It works. 5 cents went back to your wallet');
  return (
    <Dialog title={`${fresh.name} is ready`} onClose={done} wide>
      <p>Paste this setup where your agent runs{nothing ? '' : `, and it can start paying${a.available === '0' ? ` with ${stock}` : ''}`}.</p>
      <div className="seg" role="radiogroup" aria-label="Where your agent runs" style={{ margin: '20px 0 16px' }}>{([[false, 'AI app'], [true, 'My own code']] as const).map(([v, t]) => <button key={t} type="button" role="radio" aria-checked={code === v} onClick={() => setCode(v)}>{t}</button>)}</div>
      <div className="row"><Copy text={text} label="Copy setup" main onCopied={() => setTaken(true)} /></div>
      <p className="hint" style={{ marginTop: 12 }}>{!code ? 'For any app that takes MCP servers.' : ai ? 'The last two lines give it AI models, in any tool made for OpenAI.' : 'Four settings for your code.'} Treat it like a password. If you lose it, make a new one from the agent&rsquo;s page.</p>
      <details className="fold" onToggle={() => setTaken(true)}><summary>See what is in it</summary><div><pre className="code" tabIndex={0} aria-label="Agent setup">{text}</pre></div></details>
      {nothing && onGive && <section className="try"><div><h3 className="d d3">It has no money yet</h3><p>Give it some so it can pay.</p></div><button type="button" className="btn small blue" onClick={() => { done(); onGive(); }}>Give it money</button></section>}
      {enough && <section className="try"><div><h3 className="d d3">{tried ? 'It works' : 'Try it now'}</h3><p>{tried ? 'The payment is in your list.' : 'The agent sends 5 cents back to your own wallet.'}</p></div>{!tried && <button type="button" className="btn small quiet" disabled={!!busy} onClick={test}><Busy on={busy} busy="Paying">Send a test payment</Busy></button>}</section>}
      {error && <p className="err" role="alert">{error}</p>}
      <div className="row end-row"><button type="button" className="btn quiet" onClick={done}>Done</button></div>
    </Dialog>
  );
}
