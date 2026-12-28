import type { Metadata } from 'next';
import Link from 'next/link';
import { Footer, Shell } from '@/components/shell';
import './(site)/site.css';
export const metadata: Metadata = { title: 'Page not found', alternates: { canonical: null }, openGraph: { siteName: 'Rovix', images: '/og.png' } };
export default function NotFound() {
  return <Shell><main id="main" className="page-top" style={{ alignContent: 'center' }}><h1 className="d d1">This page got turned back</h1><p className="lede">There is nothing at this address. It may have moved, or the link may be wrong.</p><div className="gate-go"><Link className="btn blue" href="/">Go to the homepage</Link><Link className="btn quiet" href="/docs">Open the docs</Link></div></main><Footer /></Shell>;
}
