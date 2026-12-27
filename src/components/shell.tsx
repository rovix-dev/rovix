'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Mark } from './mark';
import { Menu } from './menu';
import { Track } from './track';

const STOPS = [['/product', 'Product'], ['/developers', 'Developers'], ['/analytics', 'Record'], ['/token', 'Token'], ['/docs', 'Docs']] as const;

export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname(), stops = STOPS.map(([href, label]) => ({ href, label, on: path === href || path.startsWith(`${href}/`) }));
  return (
    <div className="shell">
      <header className="top">
        <Link href="/" className="home" aria-label="Rovix home"><Mark size={38} /><span className="wide" aria-hidden="true">Rovix</span></Link>
        <Track stops={stops} label="Main" />
        {path === '/' ? <Link href="/app" className="top-help">Console</Link> : <Link href="/app" className="top-go on-blue">Open account</Link>}
        <Menu stops={[{ href: '/', label: 'Home', on: path === '/' }, ...stops]}><Link href="/app" className="btn blue">Open account</Link><Link href="/app" className="link">Sign in</Link></Menu>
      </header>
      {children}
    </div>
  );
}

export function Footer() {
  return (
    <footer className="foot">
      <div className="foot-top">
        <p className="foot-say lede">The money AI agents spend, and the record they earn. On Base.</p>
        <ul><li><Link href="/product">Product</Link></li><li><Link href="/developers">Developers</Link></li><li><Link href="/analytics">Record</Link></li><li><Link href="/token">Token</Link></li><li><Link href="/app">Console</Link></li></ul>
        <ul><li><Link href="/docs">Documentation</Link></li><li><Link href="/docs/status">What works today</Link></li><li><Link href="/docs/security">Security</Link></li><li><a href="https://github.com/rovix-dev/rovix">GitHub</a></li></ul>
        <ul><li><Link href="/legal/terms">Terms of Service</Link></li><li><Link href="/legal/privacy">Privacy Policy</Link></li></ul>
      </div>
      <p className="foot-end m"><span>© {new Date().getFullYear()} Rovix</span></p>
      <div className="wide" aria-hidden="true">Rovix</div>
    </footer>
  );
}
