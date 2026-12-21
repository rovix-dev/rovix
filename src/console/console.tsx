'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { RovixProtocolAbi } from '@contracts/abi';
import { Mark } from '@/components/mark';
import { AgentPage } from './agent';
import { Credits } from './credits';
import { Desk } from './desk';
import { MoneyPage } from './money';
import { Payments } from './payments';
import { Selling } from './selling';
import { Settings } from './settings';
import { RovixState, useAction, useRovix } from './state';
import { Busy, Empty, Skeleton, short } from './ui';
import { NETWORK } from './wallet';

const TABS = [['', 'Desk'], ['payments', 'Payments'], ['money', 'Money'], ['credits', 'Credits'], ['selling', 'Selling'], ['settings', 'Settings']] as const;
const VIEWS: Record<string, () => React.ReactNode> = { '': Desk, payments: Payments, money: MoneyPage, credits: Credits, selling: Selling, settings: Settings };

export function Console() { return <RovixState><Frame /></RovixState>; }

function Frame() {
  const { stage, note, data } = useRovix(), path = usePathname(), parts = path.replace(/^\/app\/?/, '').split('/').filter(Boolean), view = parts[0] ?? '', ready = stage === 'ready', sheet = useRef<HTMLDialogElement>(null);
  const View = VIEWS[view], here = (v: string) => (v === view || (v === '' && view === 'agents') ? 'page' : undefined);
  useEffect(() => { sheet.current?.close(); window.scrollTo(0, 0); }, [path]);
  const label = TABS.find(([v]) => here(v))?.[1] ?? 'Menu';
  return (
    <div className="shell con">
      <header className="rail"><Link href="/" className="rail-home" aria-label="Rovix home"><Mark size={42} /></Link>
        <nav aria-label="Console" aria-hidden={!ready}>{ready && TABS.map(([v, t]) => <Link key={v} href={`/app${v && `/${v}`}`} aria-current={here(v)}>{t}</Link>)}</nav>
        <Link href="/docs" className="rail-app on-blue"><span>Guides</span></Link></header>
      <main id="main" className="con-main">
        {NETWORK.testnet && <p className="net m">{NETWORK.name}. Test money only.{data && <> Account {short(data.account.address)}</>}</p>}
        {ready && data?.account.hold && <p className="alarm" role="alert">Payments are on hold. {data.account.hold}</p>}
        {ready && data?.account.frozen && <p className="alarm" role="alert">You froze this account, so no agent can spend from it. <Link href="/app/settings">Unfreeze it in Settings</Link></p>}
        {!ready ? <Gatehouse /> : view === 'agents' && parts[1] ? <AgentPage key={parts[1]} id={parts[1]} /> : View ? <View /> : <Empty title="Nothing here"><p>That page does not exist.</p><Link className="btn quiet" href="/app">Back to the desk</Link></Empty>}
      </main>
      <div className="bar"><Link href="/" aria-label="Rovix home"><Mark size={32} /></Link><button type="button" onClick={() => sheet.current?.showModal()} disabled={!ready}>{ready ? label : 'Console'}</button><Link href={ready && view !== '' ? '/app' : '/docs'} className="on-blue">{ready && view !== '' ? 'Desk' : 'Guides'}</Link></div>
      <dialog className="sheet" ref={sheet} aria-label="Console menu"><nav aria-label="Console" style={{ display: 'grid' }}>{TABS.map(([v, t]) => <Link key={v} href={`/app${v && `/${v}`}`} aria-current={here(v)} onClick={() => sheet.current?.close()}>{t}</Link>)}</nav><button type="button" className="btn light" style={{ marginTop: 28, alignSelf: 'start' }} onClick={() => sheet.current?.close()}>Close menu</button></dialog>
      <div className="note" role="status">{note && <p className={note.ok ? '' : 'no'}>{note.text}</p>}</div>
    </div>
  );
}

/** Everything before the desk: not set up, connect, sign in, open an account. */
function Gatehouse() {
  const { stage, wallets, wallet, connect, signIn, signOut, tx, health, refresh } = useRovix(), { busy, error, run } = useAction();
  const err = error && <p className="err" role="alert">{error}</p>;
  if (stage === 'loading') return <div className="gatehouse"><Skeleton rows={3} /></div>;
  if (stage === 'offline') return <div className="gatehouse"><h1 className="d d1">Rovix cannot be reached</h1><p className="lede">Check your connection. Your money is on Base and is not affected.</p><button type="button" className="btn blue" onClick={() => location.reload()}>Try again</button></div>;
  if (stage === 'setup') return <div className="gatehouse"><h1 className="d d1">Not connected yet</h1><p className="lede">This copy of Rovix still needs {health.missing.length === 1 ? 'one thing' : `${health.missing.length} things`} before it can hold money.</p><table className="rows"><tbody>{health.missing.map((m: any) => <tr key={m.name}><th scope="row" className="m">{m.name}</th><td>{m.what}</td></tr>)}</tbody></table><p>If this is your site, the setup page walks you through it. If not, look around the <Link href="/docs">documentation</Link> while it is being connected.</p><Link className="btn blue" href="/setup">Set up this site</Link></div>;
  if (stage === 'open') return <div className="gatehouse"><h1 className="d d1">Open your account</h1><p className="lede">This creates a contract on {NETWORK.name} that only <span className="m">{wallet ? short(wallet) : 'your wallet'}</span> controls. It takes one transaction and a little ETH for gas.</p>{err}
    {wallet ? <button type="button" className="btn blue" disabled={!!busy} onClick={() => run('Confirm in your wallet', () => tx({ address: health.protocol, abi: RovixProtocolAbi, functionName: 'createAccount' }), 'Your account is open')}><Busy on={busy} busy="Confirm in your wallet">Open account</Busy></button> : <Wallets />}
    <p className="row"><button type="button" className="link" onClick={() => run('Checking', () => refresh(true))}>I already opened one. Check again</button><button type="button" className="link" onClick={() => void signOut()}>Use another wallet</button></p></div>;
  if (stage === 'signin') return <div className="gatehouse"><h1 className="d d1">Prove it is you</h1><p className="lede">Sign a message with <span className="m">{wallet && short(wallet)}</span>. It is free, and it cannot move money or change a permission.</p>{err}<button type="button" className="btn blue" disabled={!!busy} onClick={() => run('Sign in your wallet', signIn)}><Busy on={busy} busy="Sign in your wallet">Sign in</Busy></button><p><button type="button" className="link" onClick={() => void signOut()}>Use another wallet</button></p></div>;
  return <div className="gatehouse"><h1 className="d d1">Your wallet owns the account</h1><p className="lede">Connect the wallet you want to own it. Rovix never holds your keys.</p><Wallets /></div>;

  function Wallets() {
    return <>{err}{wallets.length ? <ul className="wallets">{wallets.map((w) => <li key={w.id}><button type="button" disabled={!!busy} onClick={() => run(w.id, () => connect(w))}>{w.icon ? <img src={w.icon} alt="" width={30} height={30} /> : <span className="dot" aria-hidden="true" />}<span>{busy === w.id ? 'Check your wallet' : w.name}</span></button></li>)}</ul> : <p className="lede">No wallet was found in this browser. On a phone, open this page inside your wallet app&rsquo;s browser.</p>}</>;
  }
}
