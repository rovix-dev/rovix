'use client';
import { formatUnits, type Address } from 'viem';
import { useLoad, useRovix, type Agent } from './state';

export interface Holding { token: Address; symbol: string; name: string; units: string; price: string | null; value: string | null; /** What the owner keeps, in dollars. Agents spend `spare`, and have spent `spent` since. */ line: { keep: string; spare: string; spent: string } | null }
export interface Left { vault: Address; token: Address; symbol: string; units: string; budgets: { agent: string; units: string }[] }
export interface Stocks { hub: Address; vault: Address; opened: boolean; slippageBps: string; /** Whether House Money is there. */ canLine: boolean; older: Left[]; holdings: Holding[]; budgets: { agentId: string; token: Address; units: string }[]; inAccount: { token: Address; symbol: string; name: string; units: string }[]; listed: { token: Address; symbol: string; name: string; price: string | null }[] }

export const shares = (u: string | bigint) => formatUnits(BigInt(u), 8);
/** Shares in dollars, or null while there is no price. */
export const at = (units: bigint, price: string | null) => (price === null ? null : (units * BigInt(price)) / 10n ** 10n);

/** `s` is missing while loading, and where stocks are not offered. */
export function useStockState(): { s?: Stocks; loading: boolean } { const { health } = useRovix(), l = useLoad<Stocks>(health.stocks ? '/stocks' : null), s = l.data?.vault ? l.data : undefined; return { s, loading: !!health.stocks && !l.data && !l.error }; }
export const useStocks = () => useStockState().s;

const given = (s: Stocks | undefined, a: Agent) => s?.budgets.filter((b) => b.agentId === a.id).flatMap((b) => { const h = s.holdings.find((x) => x.token === b.token); return h ? [{ h, units: BigInt(b.units) < BigInt(h.units) ? BigInt(b.units) : BigInt(h.units) }] : []; }) ?? [];
/** What an agent may pay with, in shares and in dollars. */
export const stockWorth = (s: Stocks | undefined, a: Agent) => given(s, a).map((g) => `${shares(g.units)} ${g.h.symbol}`);
export const stockUsd = (s: Stocks | undefined, a: Agent) => given(s, a).reduce((n, g) => { const v = at(g.units, g.h.price) ?? 0n, most = g.h.line ? BigInt(g.h.line.spare) : v; return n + (v < most ? v : most); }, 0n);
