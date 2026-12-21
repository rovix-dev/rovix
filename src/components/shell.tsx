'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { Mark } from './mark';

const LINKS = [['/product', 'Product'], ['/developers', 'Developers'], ['/token', 'Token'], ['/docs', 'Docs']] as const;

export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname(), sheet = useRef<HTMLDialogElement>(null);
  const here = (href: string) => (path === href || path.startsWith(`${href}/`) ? 'page' : undefined);
  useEffect(() => { sheet.current?.close(); }, [path]);
  return (
    <div className="shell">
      <header className="rail">
        <Link href="/" className="rail-home" aria-label="Rovix home"><Mark size={42} /></Link>
        <nav aria-label="Main">{LINKS.map(([h, t]) => <Link key={h} href={h} aria-current={here(h)}>{t}</Link>)}</nav>
        <Link href="/app" className="rail-app on-blue"><span>Open console</span></Link>
      </header>
      {children}
      <div className="bar">
        <Link href="/" aria-label="Rovix home"><Mark size={32} /></Link>
        <button type="button" onClick={() => sheet.current?.showModal()}>Menu</button>
        <Link href="/app" className="on-blue">Console</Link>
      </div>
      <dialog className="sheet" ref={sheet} aria-label="Menu">
        <nav aria-label="Main" style={{ display: 'grid' }}>
          <Link href="/" onClick={() => sheet.current?.close()}>Home</Link>
          {LINKS.map(([h, t]) => <Link key={h} href={h} aria-current={here(h)} onClick={() => sheet.current?.close()}>{t}</Link>)}
        </nav>
        <button type="button" className="btn light" style={{ marginTop: 28, alignSelf: 'start' }} onClick={() => sheet.current?.close()}>Close menu</button>
      </dialog>
    </div>
  );
}

export function Footer() {
  return (
    <footer className="foot">
      <div className="foot-top">
        <p className="foot-say lede">Rovix is in testing on Base Sepolia. The contracts have not had an independent security review yet, so use test USDC only.</p>
        <ul><li><Link href="/product">Product</Link></li><li><Link href="/developers">Developers</Link></li><li><Link href="/token">Token</Link></li><li><Link href="/app">Console</Link></li></ul>
        <ul><li><Link href="/docs">Documentation</Link></li><li><Link href="/docs/status">What works today</Link></li><li><Link href="/docs/security">Security</Link></li><li><a href="https://github.com/rovix-dev/rovix">GitHub</a></li></ul>
        <ul><li><Link href="/legal/terms">Terms of Service</Link></li><li><Link href="/legal/privacy">Privacy Policy</Link></li></ul>
      </div>
      <p className="foot-end m"><span>© {new Date().getFullYear()} Rovix</span></p>
      <div className="wide" aria-hidden="true">Rovix</div>
    </footer>
  );
}
