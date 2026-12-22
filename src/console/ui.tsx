'use client';
import Link from 'next/link';
import { useEffect, useId, useRef, useState } from 'react';
import { formatUsd, parseUsd } from '@/lib/money';
import { RING } from '@/components/mark';
import { NETWORK } from './wallet';

export const usd = (v: string | bigint | number | undefined) => (v === undefined ? '' : formatUsd(v));
export const short = (a: string) => `${a.slice(0, 6)}\u2026${a.slice(-4)}`;
export const when = (d: string | null | undefined) => (d ? new Date(d).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'Never');

export function Copy({ text, label = 'Copy', main, onCopied }: { text: string; label?: string; main?: boolean; onCopied?(): void }) {
  const [s, set] = useState('');
  return <button type="button" className={main ? 'btn blue' : 'btn small quiet'} onClick={async () => { try { await navigator.clipboard.writeText(text); set('Copied'); onCopied?.(); } catch { set('Could not copy'); } setTimeout(() => set(''), 1600); }}><span aria-live="polite">{s || label}</span></button>;
}
export function Addr({ value, kind = 'address' }: { value: string; kind?: 'address' | 'tx' }) {
  return NETWORK.explorer ? <a className="m" href={`${NETWORK.explorer}/${kind}/${value}`} target="_blank" rel="noreferrer" title={value}>{short(value)}</a> : <span className="m" title={value}>{short(value)}</span>;
}

export function Dialog({ title, onClose, children, wide, top }: { title: string; onClose(): void; children: React.ReactNode; wide?: boolean; top?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => { const d = ref.current!; d.showModal(); d.focus(); return () => d.close(); }, []);
  return (
    <dialog ref={ref} tabIndex={-1} className={`dlg${wide ? ' wide-dlg' : ''}${top ? ' top-dlg' : ''}`} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }} onMouseDown={(e) => { if (e.target === e.currentTarget && e.currentTarget.matches(':modal')) onClose(); }}>
      <div className="dlg-in"><div className="dlg-top"><h2 id={id} className="d d3">{title}</h2><button type="button" className="btn small quiet" onClick={onClose}>Close</button></div>{children}</div>
    </dialog>
  );
}

export function Field({ label, hint, error, children }: { label: string; hint?: React.ReactNode; error?: string; children: (p: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => React.ReactNode }) {
  const id = useId();
  return <div className="field"><label htmlFor={id}>{label}</label>{children({ id, 'aria-describedby': hint || error ? `${id}-h` : undefined, 'aria-invalid': !!error || undefined })}{(error || hint) && <p id={`${id}-h`} className={error ? 'err' : 'hint'} role={error ? 'alert' : undefined}>{error || hint}</p>}</div>;
}

/** An amount in dollars. `max` offers a one-tap way to use everything. */
export function Money({ label, value, set, hint, max, quick = max, error }: { label: string; value: string; set(v: string): void; hint?: React.ReactNode; max?: bigint; quick?: bigint; error?: string }) {
  const n = parseUsd(value), bad = value && n === null ? 'Enter an amount in dollars, such as 25 or 0.50.' : max !== undefined && n !== null && n > max ? `The most you can use here is ${usd(max)}.` : error;
  return <Field label={label} hint={hint} error={bad}>{(p) => <div className="money"><span aria-hidden="true">$</span><input {...p} inputMode="decimal" autoComplete="off" value={value} placeholder="0.00" onChange={(e) => set(e.target.value)} />{!!quick && <button type="button" onClick={() => set(formatUsd(quick, { symbol: false }).replace(/,/g, ''))}>Use {usd(quick)}</button>}</div>}</Field>;
}

/** The mark as a gauge: the disc is what is left, the outer arc is today's budget. */
export function Gauge({ left, whole, used, off }: { left: number; whole: number; used: number; off?: boolean }) {
  const r = whole > 0 ? Math.sqrt(Math.min(1, left / whole)) * 330 : 0, u = Math.min(1, Math.max(0, used)), R = 700, len = 2 * Math.PI * R * 0.75;
  return (
    <svg className="gauge" viewBox="-130 -130 1494 1494" aria-hidden="true">
      <g transform="rotate(135 617 617)" fill="none" strokeWidth="34"><circle cx="617" cy="617" r={R} stroke="currentColor" opacity=".2" strokeDasharray={`${len} 9999`} /><circle cx="617" cy="617" r={R} stroke={u >= 0.9 ? 'var(--orange)' : 'var(--blue)'} strokeDasharray={`${len * u} 9999`} style={{ transition: 'stroke-dasharray .5s var(--move)' }} /></g>
      <path d={RING} fill={off ? 'var(--concrete)' : 'currentColor'} fillRule="evenodd" /><circle cx="617" cy="617" r={Math.max(r, left > 0 ? 24 : 0)} fill={off ? 'var(--dim)' : 'var(--blue)'} style={{ transition: 'r .5s var(--move)' }} />
    </svg>
  );
}

const TAGS: Record<string, [string, string]> = {
  active: ['on', 'Active'], empty: ['part', 'Needs money'], held: ['no', 'Paused'], suspended: ['no', 'Locked'], disabled: ['', 'Closed'], authorized: ['part', 'Sending'], submitted: ['part', 'Sending'], settled: ['on', 'Paid'], accepted: ['on', 'Paid, in credits'], failed: ['no', 'Not paid'], refunded: ['', 'Refunded'],
};
/** An agent with nothing to spend is not really active. */
export const stateOf = (a: { status: string; available: string; reserved: string; credits: string }) => (a.status === 'active' && BigInt(a.available) + BigInt(a.credits) < 10_000n && a.reserved === '0' ? 'empty' : a.status);
export const Tag = ({ s }: { s: string }) => <span className={`tag ${TAGS[s]?.[0] ?? ''}`}>{TAGS[s]?.[1] ?? s}</span>;
export const Skeleton = ({ rows = 4 }: { rows?: number }) => <div role="status" className="skels"><span className="sr">Loading</span>{Array.from({ length: rows }, (_, i) => <span key={i} className="skel" style={{ width: `${92 - (i % 3) * 14}%` }} />)}</div>;
export const Empty = ({ title, children }: { title: string; children: React.ReactNode }) => <div className="empty"><h3 className="d d3">{title}</h3><div className="lede">{children}</div></div>;
export const Busy = ({ on, children, busy }: { on: string | null; busy: string; children: React.ReactNode }) => <>{on === busy ? <><span className="spin" aria-hidden="true" />{busy}</> : children}</>;

/** A form another page can open with a link, such as /app/money?do=add. */
export function useAsked(what: string): [boolean, (v: boolean) => void] {
  const [open, set] = useState(false);
  useEffect(() => { const u = new URL(location.href); if (u.searchParams.get('do') !== what) return; u.searchParams.delete('do'); window.history.replaceState(window.history.state, '', u); set(true); }, [what]);
  return [open, set];
}

/** Two halves of one place. */
export function Halves({ at }: { at: 'usdc' | 'credits' }) {
  return <nav className="halves" aria-label="Kinds of money"><Link href="/app/money" aria-current={at === 'usdc' ? 'page' : undefined}>USDC</Link><Link href="/app/credits" aria-current={at === 'credits' ? 'page' : undefined}>Credits</Link></nav>;
}

/** Something needed now and then, one tap away. */
export const Fold = ({ title, children }: { title: string; children: React.ReactNode }) => <details className="fold"><summary>{title}</summary><div>{children}</div></details>;
