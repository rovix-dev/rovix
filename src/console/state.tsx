'use client';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Address, Hex } from 'viem';
import { findWallets, type Provider, type WalletOption } from './wallet';

/** Signing code is large and only needed once someone acts, so it arrives after the page does. */
const signing = () => import('./signing');

export class CallError extends Error { constructor(public code: string, message: string, public status: number) { super(message); } }
export async function call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  let r: Response;
  try { r = await fetch(`/api/v1${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); } catch { throw new CallError('offline', 'Could not reach Rovix. Check your connection.', 0); }
  const d = await r.json().catch(() => null);
  if (!r.ok) throw new CallError(d?.error?.code ?? 'error', d?.error?.message ?? 'Something went wrong. Try again.', r.status);
  return d;
}

export interface Agent {
  id: string; number: string; name: string; purpose: string; signer: Address; status: 'active' | 'held' | 'suspended' | 'disabled'; limits: { perPayment: string; daily: string; monthly: string; approvedPayeesOnly: boolean };
  categories: string[] | null; payees: Address[]; allocated: string; available: string; reserved: string; credits: string; creditRelease: { amount: string; releaseAt: string } | null;
  spentToday: string; spentThisMonth: string; spentTotal: string; payments: number; lastPaymentAt: string | null;
}
export interface Account { account: { address: Address; owner: Address; frozen: boolean; hold: string | null; reconciledAt: string | null }; feeBps: number; totals: Record<'funded' | 'withdrawn' | 'spent' | 'volume' | 'fees' | 'inAccount' | 'free' | 'withAgents' | 'reserved' | 'creditsFree' | 'creditsWithAgents', string> & { pending: number; activeAgents: number }; agents: Agent[] }
type Stage = 'loading' | 'setup' | 'offline' | 'connect' | 'signin' | 'open' | 'ready';
interface Boot { missing: { name: string; what: string }[]; protocol: Address | null; contracts: { usdc: Address | null }; me: Me | null; account: Account | null }
interface Me { wallet: Address; account: { address: Address } | null; provider: any }

interface Ctx {
  stage: Stage; health: any; me?: Me; wallet?: Address; wallets: WalletOption[]; data?: Account; version: number; note?: { ok: boolean; text: string };
  connect(w: WalletOption): Promise<void>; signIn(as?: Address): Promise<void>; signOut(): Promise<void>; refresh(sync?: boolean): Promise<boolean>; say(ok: boolean, text: string): void;
  tx(t: { address: Address; abi: any; functionName: string; args?: readonly unknown[] }): Promise<Hex>;
}
const C = createContext<Ctx | null>(null);
export const useRovix = () => useContext(C)!;
const LAST = 'rovix-wallet';
const remember = (v?: string) => { try { if (v) localStorage.setItem(LAST, v); else localStorage.removeItem(LAST); } catch {} };
const recall = () => { try { return localStorage.getItem(LAST); } catch { return null; } };

export function RovixState({ children }: { children: React.ReactNode }) {
  const [stage, setStage] = useState<Stage>('loading'), [health, setHealth] = useState<any>(), [me, setMe] = useState<Me>(), [wallet, setWallet] = useState<Address>(), [wallets, setWallets] = useState<WalletOption[]>([]);
  const [data, setData] = useState<Account>(), [version, setVersion] = useState(0), [note, setNote] = useState<Ctx['note']>();
  const provider = useRef<Provider>(undefined), timer = useRef<number>(undefined), tried = useRef(false);
  const say = useCallback((ok: boolean, text: string) => { setNote({ ok, text }); clearTimeout(timer.current); timer.current = window.setTimeout(() => setNote(undefined), ok ? 5000 : 9000); }, []);

  /** Who is signed in and everything about their account, in one request. */
  const show = useCallback((b: Boot) => {
    setHealth(b);
    if (b.missing.length) { setStage('setup'); return false; }
    setMe(b.me ?? undefined); setData(b.account ?? undefined);
    if (!b.me) seen.clear();
    setStage(!b.me ? (provider.current ? 'signin' : 'connect') : b.account ? 'ready' : 'open');
    if (b.me) setVersion((v) => v + 1);
    return !!b.account;
  }, []);
  const refresh = useCallback(async (sync = false) => {
    if (sync) await call('POST', '/account/sync', {}).catch(() => {});
    return show(await call<Boot>('GET', '/session'));
  }, [show]);

  useEffect(() => {
    let stop = () => {};
    (async () => {
      try {
        // The page asks for this before any of its code has arrived. Use that answer once.
        const w = window as unknown as { __rovix?: Promise<Boot | null> }, early = w.__rovix; w.__rovix = undefined;
        const b = (await early) || (await call<Boot>('GET', '/session'));
        show(b); if (b.missing.length) return;
        stop = findWallets(setWallets);
        if (b.me) void refresh(true).catch(() => {});
      } catch { setStage((s) => (s === 'loading' ? 'offline' : s)); }
    })();
    return () => stop();
  }, [refresh, show]);
  // Fetch the rest while nothing else is happening, so the first press does not wait for it.
  useEffect(() => { if (stage === 'loading' || stage === 'offline' || stage === 'setup') return; const t = setTimeout(() => void signing().catch(() => {}), 400); return () => clearTimeout(t); }, [stage]);

  // Deposits and payments happen outside this page, so look again while it is open.
  useEffect(() => { if (stage !== 'ready' && stage !== 'open') return; const t = setInterval(() => { if (document.visibilityState === 'visible') void refresh(true).catch(() => {}); }, 15_000); return () => clearInterval(t); }, [stage, refresh]);

  const attach = useCallback(async (w: WalletOption, quiet: boolean) => {
    const p = await w.open(), [a] = (await p.request({ method: quiet ? 'eth_accounts' : 'eth_requestAccounts' })) as string[];
    if (!a) { if (quiet) return undefined; throw new Error('The wallet did not share an address.'); }
    provider.current = p; setWallet(a as Address); remember(w.id);
    p.on?.('accountsChanged', (x: string[]) => { if (x[0]) setWallet(x[0] as Address); else { provider.current = undefined; setWallet(undefined); } });
    setStage((s) => (s === 'connect' ? 'signin' : s));
    return a as Address;
  }, []);
  // Come back to the wallet used last time, without a prompt.
  useEffect(() => { if (tried.current || !wallets.length) return; const w = wallets.find((x) => x.id === recall()); if (w && w.id !== 'walletconnect' && w.id !== 'base') { tried.current = true; void attach(w, true).catch(() => {}); } }, [wallets, attach]);

  const signIn = useCallback(async (as?: Address) => {
    const p = provider.current, who = as ?? wallet; if (!p || !who) throw new Error('Connect a wallet first.');
    const { message } = await call('POST', '/auth/start', { address: who });
    const { signerFor } = await signing(), signature = await signerFor(p, who).signMessage({ message });
    await call('POST', '/auth/finish', { message, signature }); await refresh(true);
  }, [wallet, refresh]);
  // Connecting and signing in are one decision, so they are one tap.
  const connect = useCallback(async (w: WalletOption) => { const a = await attach(w, false); if (a && stage !== 'ready' && stage !== 'open') await signIn(a); }, [attach, signIn, stage]);
  const signOut = useCallback(async () => { await call('POST', '/auth/end').catch(() => {}); await provider.current?.disconnect?.().catch(() => {}); provider.current = undefined; remember(); seen.clear(); setWallet(undefined); setMe(undefined); setData(undefined); setStage('connect'); }, []);

  const tx = useCallback(async (t: Parameters<Ctx['tx']>[0]) => {
    if (!provider.current || !wallet) throw new Error('Your wallet is not connected on this device. Connect it under Settings to make changes.');
    const owner = data?.account.owner ?? me?.wallet;
    if (owner && wallet.toLowerCase() !== owner.toLowerCase()) throw new Error(`Switch your wallet to ${owner.slice(0, 6)}\u2026${owner.slice(-4)}, which owns this account.`);
    const { sendTx } = await signing(), hash = await sendTx(provider.current, wallet, t);
    try { await call('POST', '/account/sync', { txHash: hash }); } catch (e: any) {
      // The wallet has already sent it. Only a refusal by the network means it did not happen, so never invite a second try.
      if (e.code === 'transaction_failed') throw e;
      throw new Error('Your transaction was sent, but this page is still catching up. Do not repeat it. It will show here within a few minutes.');
    }
    await refresh(); return hash;
  }, [wallet, data, me, refresh]);

  const value = useMemo<Ctx>(() => ({ stage, health, me, wallet, wallets, data, version, note, connect, signIn, signOut, refresh, say, tx }), [stage, health, me, wallet, wallets, data, version, note, connect, signIn, signOut, refresh, say, tx]);
  return <C.Provider value={value}>{children}</C.Provider>;
}

/** Runs one action at a time, with its progress and result always visible. */
export function useAction() {
  const { say } = useRovix(), [busy, setBusy] = useState<string | null>(null), [error, setError] = useState('');
  const run = useCallback(async (label: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(label); setError('');
    try { await fn(); if (done) say(true, done); return true; } catch (e) { const m = e instanceof CallError ? e.message : (await signing()).explain(e); setError(m); say(false, m); return false; } finally { setBusy(null); }
  }, [say]);
  return { busy, error, run, clear: () => setError('') };
}
/** What each screen showed last. Coming back shows it at once, and fresh figures replace it when they arrive. */
const seen = new Map<string, unknown>();
export function useLoad<T>(path: string | null): { data?: T; error?: string; reload(): void } {
  const { version } = useRovix(), [s, set] = useState<{ data?: T; error?: string; path?: string }>({}), [n, bump] = useState(0);
  useEffect(() => { if (!path) return; let on = true; call<T>('GET', path).then((data) => { seen.set(path, data); if (on) set({ data, path }); }).catch((e) => on && set((o) => ({ ...o, error: e.message }))); return () => { on = false; }; }, [path, version, n]);
  return { data: s.path === path && s.data !== undefined ? s.data : path ? (seen.get(path) as T | undefined) : undefined, error: s.error, reload: () => bump((x) => x + 1) };
}
