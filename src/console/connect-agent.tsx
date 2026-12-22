'use client';
import { useState } from 'react';
import type { Address, Hex } from 'viem';
import type { Category } from '@/lib/policy';
import { useAction, useRovix, type Agent } from './state';
import { Busy, Copy, Dialog } from './ui';

const origin = () => (typeof location === 'undefined' ? '' : location.origin);
const envOf = (account: string, id: string, key: string) => ({ ROVIX_ACCOUNT: account, ROVIX_AGENT_ID: id, ROVIX_AGENT_KEY: key, ROVIX_API_URL: origin() });
const asCode = (e: Record<string, string>) => Object.entries(e).map(([k, v]) => `${k}=${v}`).join('\n');
const asApp = (env: Record<string, string>) => JSON.stringify({ mcpServers: { rovix: { command: 'npx', args: ['-y', `${origin()}/sdk/rovix-mcp.tgz`], env } } }, null, 2);

/**
 * A key just made for an agent. A phone can drop this page while its owner confirms in
 * another app, so it waits in this tab until the agent has been set up, and no longer.
 */
export interface Fresh { signer: Address; key: Hex; name: string; purpose?: string; categories?: Category[] | null }
const SLOT = 'rovix-new-agent';
export const keep = (f: Fresh) => { try { sessionStorage.setItem(SLOT, JSON.stringify(f)); } catch {} };
export const kept = (): Fresh | null => { try { return JSON.parse(sessionStorage.getItem(SLOT) ?? 'null'); } catch { return null; } };
export const drop = () => { try { sessionStorage.removeItem(SLOT); } catch {} };

/** Shown once an agent exists: hand it its setup, and see that it works. */
export function ConnectAgent({ a, fresh, onClose }: { a: Agent; fresh: Fresh; onClose(): void }) {
  const { data, refresh } = useRovix(), { busy, error, run } = useAction(), [code, setCode] = useState(false), [tried, setTried] = useState(false);
  const env = envOf(data!.account.address, a.number, fresh.key), text = code ? asCode(env) : asApp(env), done = () => { drop(); onClose(); }, enough = BigInt(a.available) >= 51_000n && !a.limits.approvedPayeesOnly;
  const test = () => run('Paying', async () => {
    const { Rovix } = await import('../../packages/sdk/src');
    await new Rovix({ account: env.ROVIX_ACCOUNT, agentId: a.number, privateKey: fresh.key, apiUrl: origin() }).pay({ payee: data!.account.owner, amount: 50_000n }, { rail: 'account' });
    setTried(true); await refresh(true);
  }, 'It works. 5 cents went back to your wallet');
  return (
    <Dialog title={`${a.name} is ready`} onClose={done} wide>
      <p>Paste this setup where your agent runs, and it can start paying.</p>
      <div className="seg" role="radiogroup" aria-label="Where your agent runs" style={{ margin: '20px 0 16px' }}>{([[false, 'AI app'], [true, 'My own code']] as const).map(([v, t]) => <button key={t} type="button" role="radio" aria-checked={code === v} onClick={() => setCode(v)}>{t}</button>)}</div>
      <div className="row"><Copy text={text} label="Copy setup" main /></div>
      <p className="hint" style={{ marginTop: 12 }}>{code ? 'Four settings for your code.' : 'For any app that takes MCP servers.'} Treat it like a password. If you lose it, make a new one from the agent&rsquo;s page.</p>
      <details className="fold"><summary>See what is in it</summary><div><pre className="code" tabIndex={0} aria-label="Agent setup">{text}</pre></div></details>
      {enough && <section className="try"><div><h3 className="d d3">{tried ? 'It works' : 'Try it now'}</h3><p>{tried ? 'The payment is in your list.' : 'The agent sends 5 cents back to your own wallet.'}</p></div>{!tried && <button type="button" className="btn small quiet" disabled={!!busy} onClick={test}><Busy on={busy} busy="Paying">Send a test payment</Busy></button>}</section>}
      {error && <p className="err" role="alert">{error}</p>}
      <div className="row end-row"><button type="button" className="btn quiet" onClick={done}>Done</button></div>
    </Dialog>
  );
}
