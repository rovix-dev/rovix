'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { RovixProtocolAbi } from '@contracts/abi';
import { Mark } from '@/components/mark';
import { Track } from '@/components/track';
import { AgentPage } from './agent';
import { Credits } from './credits';
import { Agents, Overview } from './desk';
import { MoneyPage } from './money';
import { Payments } from './payments';
import { Selling } from './selling';
import { Settings } from './settings';
import { RovixState, useAction, useRovix } from './state';
import { Busy, Empty, Skeleton, short } from './ui';
import { NETWORK } from './wallet';

const STOPS = [['', 'Overview'], ['money', 'Money'], ['agents', 'Agents'], ['payments', 'Payments'], ['selling', 'Selling'], ['settings', 'Settings']] as const;
const VIEWS: Record<string, () => React.ReactNode> = { '': Overview, money: MoneyPage, credits: Credits, agents: Agents, payments: Payments, selling: Selling, settings: Settings };

export function Console() { return <RovixState><Frame /></RovixState>; }

function Frame() {
  const { stage, note, data } = useRovix(), path = usePathname(), parts = path.replace(/^\/app\/?/, '').split('/').filter(Boolean), view = parts[0] ?? '', ready = stage === 'ready', sheet = useRef<HTMLDialogElement>(null), [phone, setPhone] = useState(false);
  const View = VIEWS[view], here = (v: string) => v === view || (v === 'money' && view === 'credits');
  useEffect(() => { sheet.current?.close(); window.scrollTo(0, 0); }, [path]);
  useEffect(() => { const m = matchMedia('(max-width: 899px)'), f = () => setPhone(m.matches); f(); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);
  const all = STOPS.map(([v, label]) => ({ href: `/app${v && `/${v}`}`, label, on: here(v) })), late = all.slice(4), inMore = late.some((s) => s.on);
  return (
    <div className="shell con">
      <header className="top">
        <Link href="/" className="home" aria-label="Rovix home"><Mark size={38} /><span className="wide" aria-hidden="true">Rovix</span></Link>
        {ready ? <Track stops={phone ? all.slice(0, 4) : all} label="Console" more={phone && <button type="button" aria-haspopup="dialog" aria-current={inMore ? 'page' : undefined} onClick={() => sheet.current?.showModal()}>{inMore ? late.find((s) => s.on)!.label : 'More'}</button>} /> : <Opening stage={stage} />}
        <Link href="/docs" className="top-help">Help</Link>
      </header>
      <main id="main" className="con-main">
        {NETWORK.testnet && <p className="net m">{NETWORK.name}, not real USDC.{data && <> Account {short(data.account.address)}</>}</p>}
        {ready && data?.account.hold && <p className="alarm" role="alert">Payments are on hold. {data.account.hold}</p>}
        {ready && data?.account.frozen && <p className="alarm" role="alert">You froze this account, so no agent can spend from it. <Link href="/app/settings">Unfreeze it in Settings</Link></p>}
        {!ready ? <Gatehouse /> : view === 'agents' && parts[1] ? <AgentPage key={parts[1]} id={parts[1]} /> : View ? <View /> : <Empty title="Nothing here"><p>That page does not exist.</p><Link className="btn quiet" href="/app">Go to Overview</Link></Empty>}
      </main>
      <dialog className="sheet" ref={sheet} aria-label="More" onMouseDown={(e) => { if (e.target === e.currentTarget) sheet.current?.close(); }}>{late.map((s) => <Link key={s.href} href={s.href} onClick={() => sheet.current?.close()}>{s.label}</Link>)}<Link href="/docs">Help</Link><button type="button" onClick={() => sheet.current?.close()}>Close</button></dialog>
      <div className="note" role="status">{note && <p className={note.ok ? '' : 'no'}>{note.text}</p>}</div>
    </div>
  );
}

/** Before there is an account, the line shows how far along opening one is. */
function Opening({ stage }: { stage: string }) {
  const at = stage === 'open' ? 1 : 0;
  if (stage === 'setup' || stage === 'offline' || stage === 'loading') return <div className="track" />;
  return <ol className="track opening" aria-label="Opening an account">{['Connect wallet', 'Open account', 'Add USDC'].map((t, i) => <li key={t} aria-current={i === at ? 'step' : undefined} className={i < at ? 'done' : ''}><span>{t}</span>{i === at && <i className="ball" aria-hidden="true" />}</li>)}</ol>;
}

/** Everything before the desk: not set up, connect, sign in, open an account. */
function Gatehouse() {
  const { stage, wallets, wallet, connect, signIn, signOut, tx, health, refresh } = useRovix(), { busy, error, run } = useAction();
  const err = error && <p className="err" role="alert">{error}</p>;
  if (stage === 'loading') return <div className="gatehouse"><Skeleton rows={3} /></div>;
  if (stage === 'offline') return <div className="gatehouse"><h1 className="d d1">Rovix cannot be reached</h1><p className="lede">Check your connection. Your money is on Base and is not affected.</p><button type="button" className="btn blue" onClick={() => location.reload()}>Try again</button></div>;
  if (stage === 'setup') return <div className="gatehouse"><h1 className="d d1">Not connected yet</h1><p className="lede">This copy of Rovix still needs {health.missing.length === 1 ? 'one thing' : `${health.missing.length} things`} before it can hold money.</p><table className="rows"><tbody>{health.missing.map((m: any) => <tr key={m.name}><th scope="row" className="m">{m.name}</th><td>{m.what}</td></tr>)}</tbody></table><p>If this is your site, the setup page walks you through it. If not, look around the <Link href="/docs">documentation</Link> while it is being connected.</p><Link className="btn blue" href="/setup">Set up this site</Link></div>;
  if (stage === 'open') return <div className="gatehouse"><h1 className="d d1">One confirmation left</h1><p className="lede">This creates a contract on {NETWORK.name} that only <span className="m">{wallet ? short(wallet) : 'your wallet'}</span> controls. It takes one transaction and a little ETH for gas.</p>{err}
    {wallet ? <button type="button" className="btn blue" disabled={!!busy} onClick={() => run('Confirm in your wallet', () => tx({ address: health.protocol, abi: RovixProtocolAbi, functionName: 'createAccount' }), 'Your account is open')}><Busy on={busy} busy="Confirm in your wallet">Open account</Busy></button> : <Wallets />}
    <p className="row"><button type="button" className="link" onClick={() => run('Checking', () => refresh(true))}>I already opened one. Check again</button><button type="button" className="link" onClick={() => void signOut()}>Use another wallet</button></p></div>;
  if (stage === 'signin') return <div className="gatehouse"><h1 className="d d1">Sign in</h1><p className="lede">Sign a message with <span className="m">{wallet && short(wallet)}</span>. It is free, and it cannot move money or change a permission.</p>{err}<button type="button" className="btn blue" disabled={!!busy} onClick={() => run('Sign in your wallet', signIn)}><Busy on={busy} busy="Sign in your wallet">Sign in</Busy></button><p><button type="button" className="link" onClick={() => void signOut()}>Use another wallet</button></p></div>;
  return <div className="gatehouse"><h1 className="d d1">Open your account</h1><p className="lede">Choose the wallet that will own it. You will sign a message to prove it is yours, which is free and moves nothing.</p><Wallets /></div>;

  function Wallets() {
    return <>{err}{wallets.length ? <ul className="wallets">{wallets.map((w) => <li key={w.id}><button type="button" disabled={!!busy} onClick={() => run(w.id, () => connect(w))}>{w.icon ? <img src={w.icon} alt="" width={30} height={30} /> : <span className="dot" aria-hidden="true" />}<span>{busy === w.id ? 'Check your wallet' : w.name}</span></button></li>)}</ul> : <p className="lede">No wallet was found in this browser. On a phone, open this page inside your wallet app&rsquo;s browser.</p>}</>;
  }
}
