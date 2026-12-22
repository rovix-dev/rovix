'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { Mark } from './mark';
import type { Stop } from './track';

/**
 * Phones only. One button in the corner that lists every place there is, on the same
 * line the desktop header uses, turned upright. Close sits exactly where Menu was.
 */
export function Menu({ stops, children }: { stops: Stop[]; children?: React.ReactNode }) {
  const box = useRef<HTMLDialogElement>(null), path = usePathname(), close = () => box.current?.close();
  useEffect(() => { box.current?.close(); }, [path]);
  // A phone turned on its side, or a window made wider, must not leave the menu stranded.
  useEffect(() => { const m = matchMedia('(min-width: 900px)'); m.addEventListener('change', close); return () => m.removeEventListener('change', close); }, []);
  // Focus the panel, not the first link in it: iPhones outline whatever gets focus here.
  const open = () => { box.current?.showModal(); box.current?.focus(); };
  return (
    <>
      <button type="button" className="menu-btn" aria-haspopup="dialog" onClick={open}>Menu</button>
      <dialog className="menu" ref={box} tabIndex={-1} aria-label="Menu">
        <div className="menu-top"><Link href="/" className="home" aria-label="Rovix home" onClick={close}><Mark size={38} /><span className="wide" aria-hidden="true">Rovix</span></Link><button type="button" className="menu-btn" onClick={close}>Close</button></div>
        <nav aria-label="All pages"><ul>{stops.map((s) => <li key={s.href}><Link href={s.href} aria-current={s.on ? 'page' : undefined} onClick={close}>{s.label}</Link></li>)}</ul></nav>
        {children && <div className="menu-end">{children}</div>}
      </dialog>
    </>
  );
}
