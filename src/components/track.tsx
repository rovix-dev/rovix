'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

export interface Stop { href: string; label: string; on: boolean }

/**
 * The way around Rovix: one line with stops on it, in the order money moves. The ball
 * from the mark rolls to wherever you are. Labels are always visible and always level.
 */
export function Track({ stops, label, more }: { stops: Stop[]; label: string; more?: React.ReactNode }) {
  const nav = useRef<HTMLElement>(null), [x, setX] = useState<number | null>(null), at = stops.findIndex((s) => s.on);
  useEffect(() => {
    const el = nav.current; if (!el) return;
    const place = () => { const a = el.querySelector<HTMLElement>('[aria-current]'); setX(a ? a.offsetLeft + a.offsetWidth / 2 : null); };
    place(); const ro = new ResizeObserver(place); ro.observe(el); void document.fonts?.ready.then(place);
    return () => ro.disconnect();
  }, [at, stops.length]);
  return (
    <nav className="track" aria-label={label} ref={nav}>
      {stops.map((s) => <Link key={s.href} href={s.href} aria-current={s.on ? 'page' : undefined}>{s.label}</Link>)}
      {more}
      <span className={`ball${x === null ? ' off' : ''}`} aria-hidden="true" style={{ transform: `translateX(${x ?? 0}px)` }} />
    </nav>
  );
}
