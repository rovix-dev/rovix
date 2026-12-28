import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import './globals.css';

const display = localFont({ src: '../fonts/anybody.woff2', variable: '--font-display', weight: '600 900', declarations: [{ prop: 'font-stretch', value: '60% 150%' }], display: 'swap', adjustFontFallback: 'Arial' });
const body = localFont({ src: '../fonts/schibsted.woff2', variable: '--font-body', weight: '400 750', display: 'swap', adjustFontFallback: 'Arial' });
const mono = localFont({ src: '../fonts/martian-mono.woff2', variable: '--font-mono', weight: '400 700', declarations: [{ prop: 'font-stretch', value: '75%' }], display: 'swap', preload: false });

const site = process.env.NEXT_PUBLIC_SITE_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : 'http://localhost:3000');
const description = 'One balance on Base for AI models, payments and agents. You set the limits.';
export const metadata: Metadata = {
  metadataBase: new URL(site), title: { default: 'Rovix: the account layer for AI agents on Base', template: '%s | Rovix' }, description, applicationName: 'Rovix',
  // With no title here, each page is shared under its own. './' is the address of the page itself.
  alternates: { canonical: './' }, openGraph: { type: 'website', siteName: 'Rovix', url: './', images: [{ url: '/og.png', width: 1200, height: 630, alt: 'Rovix. Agents that pay. Limits that hold.' }] },
  twitter: { card: 'summary_large_image' }, icons: { icon: [{ url: '/icon.svg', type: 'image/svg+xml' }, { url: '/icon-192.png', sizes: '192x192' }], apple: '/apple-icon.png' },
};
export const viewport: Viewport = { themeColor: '#0d0f13', width: 'device-width', initialScale: 1, viewportFit: 'cover' };

export default function Root({ children }: { children: React.ReactNode }) {
  return <html lang="en" className={`${display.variable} ${body.variable} ${mono.variable}`}><body><a className="skip" href="#main">Skip to content</a>{children}</body></html>;
}
