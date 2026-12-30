'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Suspense, lazy, useEffect } from 'react';
import { Mark } from '@/components/mark';
import { Menu } from '@/components/menu';
import { Track } from '@/components/track';
import { Agents, Overview, warmDesk } from './desk';
import { RovixState, signing, useAction, useRovix } from './state';
import { Busy, Dialog, Empty, Skeleton, short } from './ui';
import { NETWORK, type WalletOption } from './wallet';

const STOPS = [['', 'Overview'], ['money', 'Money'], ['agents', 'Agents'], ['payments', 'Payments'], ['trade', 'Trade'], ['settings', 'Settings']] as const;
/** Each screen is its own download. All of them are fetched once the first one is up, so moving between them never waits. */
const parts = { agent: () => import('./agent'), money: () => import('./money'), credits: () => import('./credits'), payments: () => import('./payments'), selling: () => import('./selling'), settings: () => import('./settings'), allow: () => import('./apps'), trade: () => import('./trade'), admin: () => import('./admin') };
const AgentPage = lazy(() => parts.agent().then((m) => ({ default: m.AgentPage }))), MoneyPage = lazy(() => parts.money().then((m) => ({ default: m.MoneyPage }))), Credits = lazy(() => parts.credits().then((m) => ({ default: m.Credits }))), Payments = lazy(() => parts.payments().then((m) => ({ default: m.Payments }))), Selling = lazy(() => parts.selling().then((m) => ({ default: m.Selling }))), Settings = lazy(() => parts.settings().then((m) => ({ default: m.Settings }))), Allow = lazy(() => parts.allow().then((m) => ({ default: m.Allow }))), Asking = lazy(() => parts.allow().then((m) => ({ default: m.Asking }))), TradePage = lazy(() => parts.trade().then((m) => ({ default: m.TradePage }))), DeskPage = lazy(() => parts.trade().then((m) => ({ default: m.DeskPage })));

/** The four that sit in the phone's tab bar. */
const ICONS: Record<string, React.ReactNode> = {
  '': <path d="M3.5 11 12 3.5 20.5 11V20.5H14.5V14.5H9.5V20.5H3.5Z" />,
  money: <><path d="M20.5 8V4.5H3.5V19.5H20.5V16" /><path d="M21.5 8H15.5A4 4 0 0 0 15.5 16H21.5Z" /></>,
  agents: <><path d="M19.8 8.2A8.7 8.7 0 1 0 19.8 15.8" /><circle cx="12" cy="12" r="2.6" fill="currentColor" /></>,
  payments: <path d="M5 3.5H19V20.5L16.7 18.7 14.3 20.5 12 18.7 9.7 20.5 7.3 18.7 5 20.5ZM9 8.5H15M9 13H15" />,
};
const VIEWS: Record<string, React.ComponentType> = { '': Overview, money: MoneyPage, credits: Credits, agents: Agents, payments: Payments, selling: Selling, settings: Settings, allow: Allow, trade: TradePage };

const Admin = lazy(() => parts.admin().then((m) => ({ default: m.Admin })));
export function Console() { return <RovixState><Frame /></RovixState>; }

function Frame() {
  const { stage, note, data } = useRovix(), path = usePathname(), where = path.replace(/^\/app\/?/, '').split('/').filter(Boolean), view = where[0] ?? '', ready = stage === 'ready', admin = view === 'admin' && (ready || stage === 'open');
  const View = VIEWS[view], here = (v: string) => v === view || (v === 'money' && view === 'credits') || (v === 'settings' && (view === 'selling' || view === 'admin'));
  useEffect(() => { window.scrollTo(0, 0); }, [path]);
  useEffect(() => { if (!ready) return; const t = setTimeout(() => [...Object.values(parts), warmDesk].forEach((p) => void p().catch(() => {})), 500); return () => clearTimeout(t); }, [ready]);
  const stops = STOPS.map(([v, label]) => ({ href: `/app${v && `/${v}`}`, label, on: here(v), icon: ICONS[v] && <svg viewBox="0 0 24 24" width="25" height="25" aria-hidden="true">{ICONS[v]}</svg> }));
  return (
    <div className="shell con">
      <header className="top">
        <Link href="/" className="home" aria-label="Rovix home"><Mark size={38} /><span className="wide" aria-hidden="true">Rovix</span></Link>
        {ready ? <Track stops={stops} label="Console" /> : <Opening stage={stage} />}
        <Link href="/docs" className={`top-help${ready ? ' wide-only' : ''}`}>Help</Link>
        {ready && <Menu stops={stops}><Link href="/docs" className="link">Help</Link><Link href="/" className="link">Rovix website</Link></Menu>}
      </header>
      <main id="main" className="con-main">
        {NETWORK.testnet && <p className="net m">{NETWORK.name}, not real USDC.{data && <> Account {short(data.account.address)}</>}</p>}
        {ready && data?.account.hold && <p className="alarm" role="alert">Payments are on hold. {data.account.hold}</p>}
        {ready && data?.account.frozen && <p className="alarm" role="alert">Your account is frozen, so agents cannot spend. <Link href="/app/settings">Unfreeze it</Link></p>}
        {ready && view !== 'allow' && <Suspense fallback={null}><Asking key={path} /></Suspense>}
        <Suspense fallback={<Skeleton rows={4} />}>{admin ? <Admin /> : !ready ? <Gatehouse /> : view === 'agents' && where[1] ? <AgentPage key={where[1]} id={where[1]} /> : view === 'trade' && where[1] ? <DeskPage key={where[1]} id={where[1]} /> : View ? <View /> : <Empty title="Nothing here"><p>That page does not exist.</p><Link className="btn quiet" href="/app">Go to Overview</Link></Empty>}</Suspense>
      </main>
      <AskWallet />
      <div className="note" role="status">{note && <p className={note.ok ? '' : 'no'}>{note.text}</p>}</div>
    </div>
  );
}

/** Before there is an account, the line shows how far along opening one is. */
function Opening({ stage }: { stage: string }) {
  const at = stage === 'open' ? 1 : 0;
  if (stage === 'setup' || stage === 'offline' || stage === 'loading') return <div className="track" />;
  return <ol className="track opening" aria-label="Opening an account">{['Connect wallet', 'Open account', 'Add money'].map((t, i) => <li key={t} aria-current={i === at ? 'step' : undefined} className={i < at ? 'done' : ''}><span>{t}</span>{i === at && <i className="ball" aria-hidden="true" />}</li>)}</ol>;
}

/** Plain signs for the ways in that bring no picture of their own: a code to scan, a key, a wallet. */
function WalletIcon({ id }: { id: string }) {
  return <svg viewBox="0 0 44 44" width="44" height="44" aria-hidden="true"><path d="M0 0H33L44 12V44H0Z" fill="var(--ink)" /><g fill="none" stroke="var(--paper)" strokeWidth="2.6">
    {id === 'walletconnect' ? <><path d="M11.5 11.5H19.5V19.5H11.5ZM11.5 24.5H19.5V32.5H11.5ZM24.5 11.5H32.5V19.5H24.5Z" /><path d="M23 25.5H27.5M31 25.5H34M27 29.5H31.5M23 33H27M31 33H34" /></>
      : id === 'base' ? <><circle cx="17" cy="22" r="6" /><path d="M23 22H34V28M29 22V27" /></>
      : <><path d="M33 17V12.5H11V31.5H33V27" /><path d="M34 17H27.5A5 5 0 0 0 27.5 27H34Z" /></>}
  </g></svg>;
}

function WalletList({ busy, pick }: { busy: string | null; pick(w: WalletOption): void }) {
  const { wallets } = useRovix();
  if (!wallets.length) return <p className="lede">No wallet found. On a phone, open this page in your wallet app.</p>;
  return <ul className="wallets">{wallets.map((w) => <li key={w.id}><button type="button" disabled={!!busy} onPointerDown={() => void w.warm?.().catch(() => {})} onClick={() => pick(w)}>{w.icon ? <img src={w.icon} alt="" width={44} height={44} /> : <WalletIcon id={w.id} />}<span className="wallet-name">{w.name}<small>{busy === w.id ? (w.id === 'walletconnect' ? 'Opening' : 'Check your wallet') : w.hint}</small></span></button></li>)}</ul>;
}

/** Appears only when something needs a signature and no wallet is here. What was being done carries on afterwards. */
function AskWallet() {
  const { asking } = useRovix(), { busy, error, run } = useAction();
  if (!asking) return null;
  return <Dialog title="Connect your wallet" onClose={asking.cancel} top><p>You need it to confirm this. Use the one that owns this account.</p>{error && <p className="err" role="alert">{error}</p>}<WalletList busy={busy} pick={(w) => void run(w.id, () => asking.pick(w))} /></Dialog>;
}

/** Everything before the desk: not set up, connect, sign in, open an account. */
function Gatehouse() {
  const { stage, wallets, wallet, connect, signIn, signOut, tx, health, refresh } = useRovix(), { busy, error, run } = useAction();
  // Half a megabyte of wallet code, so it waits for a sign that someone is here: a touch, a scroll, the mouse or a key. It is
  // then on its way before they have chosen. Pressing a wallet fetches that one first.
  useEffect(() => { if (stage !== 'connect') return; if ((navigator as any).connection?.saveData) return; const signs = ['pointerdown', 'pointermove', 'keydown', 'scroll'], stop = () => signs.forEach((s) => removeEventListener(s, start)), start = () => { stop(); void signing().catch(() => {}); wallets.forEach((w) => void w.warm?.().catch(() => {})); }; signs.forEach((s) => addEventListener(s, start, { passive: true })); return stop; }, [stage, wallets]);
  const openAccount = () => run('Confirm in your wallet', async () => {
    const [{ chainReader }, { RovixProtocolAbi }] = await Promise.all([import('./signing'), import('@contracts/abi')]);
    // A wallet that already opened one must never pay to open another because this page was slow to notice.
    const have = await chainReader().readContract({ address: health.protocol, abi: RovixProtocolAbi, functionName: 'accountsOpenedBy', args: [wallet!] }).catch(() => []) as readonly string[];
    if (have.length) { if (!(await refresh(true))) throw new Error('Your account is already open. This page is still catching up, so there is nothing to press. It will show here within a few minutes.'); return; }
    await tx({ address: health.protocol, abi: RovixProtocolAbi, functionName: 'createAccount' });
  }, 'Your account is open');
  const err = error && <p className="err" role="alert">{error}</p>;
  if (stage === 'loading') return <div className="gatehouse"><Skeleton rows={3} /></div>;
  if (stage === 'offline') return <div className="gatehouse"><h1 className="d d1">Rovix cannot be reached</h1><p className="lede">Check your connection. Your money is not affected.</p><button type="button" className="btn blue" onClick={() => location.reload()}>Try again</button></div>;
  if (stage === 'setup') return <div className="gatehouse"><h1 className="d d1">Not connected yet</h1><p className="lede">This copy of Rovix still needs {health.missing.length === 1 ? 'one thing' : `${health.missing.length} things`} before it can hold money.</p><table className="rows"><tbody>{health.missing.map((m: any) => <tr key={m.name}><th scope="row" className="m">{m.name}</th><td>{m.what}</td></tr>)}</tbody></table><p>If this is your site, set it up below. If not, see the <Link href="/docs">docs</Link>.</p><Link className="btn blue" href="/setup">Set up this site</Link></div>;
  if (stage === 'open') return <div className="gatehouse"><h1 className="d d1">One confirmation left</h1><p className="lede">Confirm in your wallet to open your account. You need a little ETH on Base for the network fee.</p>{err}
    {wallet ? <button type="button" className="btn blue" disabled={!!busy} onClick={openAccount}><Busy on={busy} busy="Confirm in your wallet">Open account</Busy></button> : <Wallets />}
    <p className="row"><button type="button" className="link" onClick={() => run('Checking', () => refresh(true))}>Check again</button><button type="button" className="link" onClick={() => void signOut()}>Use another wallet</button></p></div>;
  if (stage === 'signin') return <div className="gatehouse"><h1 className="d d1">Sign in</h1><p className="lede">Sign a message in your wallet. It is free and moves no money.</p>{err}<button type="button" className="btn blue" disabled={!!busy} onClick={() => run('Sign in your wallet', signIn)}><Busy on={busy} busy="Sign in your wallet">Sign in</Busy></button><p><button type="button" className="link" onClick={() => void signOut()}>Use another wallet</button></p></div>;
  return <div className="gatehouse"><h1 className="d d1">Open your account</h1><p className="lede">Choose your wallet. Signing in is free and moves no money.</p><Wallets /></div>;

  function Wallets() { return <>{err}<WalletList busy={busy} pick={(w) => run(w.id, () => connect(w))} /></>; }
}
