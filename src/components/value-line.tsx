'use client';
import { useRef, useState } from 'react';
import { formatUsd } from '@/lib/money';

const W = 1000, H = 260, day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
/** One line: what a desk was worth each day. The thin line is where it started. The same days are in a table for anyone who cannot use the picture. */
export function ValueLine({ values, start, label }: { values: [string, string][]; start: string; label: string }) {
  const [at, setAt] = useState<number | null>(null), box = useRef<HTMLDivElement>(null);
  if (values.length < 2) return null;
  const n = values.map(([, v]) => Number(v)), s = Number(start), lo = Math.min(...n, s), hi = Math.max(...n, s), pad = (hi - lo || Math.abs(s) * 0.01 || 1) * 0.12, x = (i: number) => (i / (n.length - 1)) * W, y = (v: number) => H - ((v - lo + pad) / (hi - lo + 2 * pad)) * H;
  const shown = at ?? n.length - 1, move = (e: React.PointerEvent) => { const r = box.current!.getBoundingClientRect(); setAt(Math.max(0, Math.min(n.length - 1, Math.round(((e.clientX - r.left) / r.width) * (n.length - 1))))); };
  return <figure style={{ margin: '24px 0' }}>
    <figcaption style={{ display: 'flex', justifyContent: 'space-between', gap: 16, marginBottom: 10 }}><b>{formatUsd(BigInt(values[shown][1]) / 10_000n * 10_000n)}</b><span>{day(values[shown][0])}</span></figcaption>
    <div ref={box} onPointerMove={move} onPointerDown={move} onPointerLeave={() => setAt(null)} style={{ position: 'relative', touchAction: 'pan-y' }}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${label}, from ${formatUsd(BigInt(values[0][1]))} on ${day(values[0][0])} to ${formatUsd(BigInt(values.at(-1)![1]))} on ${day(values.at(-1)![0])}`} style={{ display: 'block', width: '100%', height: 'clamp(150px, 22vw, 260px)' }}>
        <path d={`M0 ${y(s)}H${W}`} stroke="var(--rule)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        <path d={`M${n.map((v, i) => `${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join('L')}`} fill="none" stroke="var(--blue)" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        {at !== null && <path d={`M${x(at)} 0V${H}`} stroke="currentColor" strokeWidth="1" vectorEffect="non-scaling-stroke" />}
      </svg>
      <span aria-hidden="true" style={{ position: 'absolute', left: `${x(shown) / 10}%`, top: `${(y(n[shown]) / H) * 100}%`, width: 10, height: 10, margin: '-5px 0 0 -5px', borderRadius: '50%', background: 'var(--blue)' }} />
    </div>
    <table className="sr"><caption>{label}</caption><tbody>{values.map(([d, v]) => <tr key={d}><th scope="row">{day(d)}</th><td>{formatUsd(BigInt(v))}</td></tr>)}</tbody></table>
  </figure>;
}
export const percent = (bps: number) => `${bps > 0 ? '+' : ''}${(bps / 100).toFixed(2)}%`;
