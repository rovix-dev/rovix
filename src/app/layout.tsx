import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import { Facts } from '@/components/facts';
import { SITE } from '@/content/site';
import './globals.css';

// What stands in while a font loads is in globals.css, sized to match it so nothing moves when it arrives.
const display = localFont({ src: '../fonts/anybody.woff2', variable: '--font-display', weight: '600 900', declarations: [{ prop: 'font-stretch', value: '60% 150%' }], display: 'swap', adjustFontFallback: false, fallback: ['rovix-display'] });
const body = localFont({ src: '../fonts/schibsted.woff2', variable: '--font-body', weight: '400 750', display: 'swap', adjustFontFallback: false, fallback: ['rovix-body'] });
const mono = localFont({ src: '../fonts/martian-mono.woff2', variable: '--font-mono', weight: '400 700', declarations: [{ prop: 'font-stretch', value: '75%' }], display: 'swap', preload: false, adjustFontFallback: false, fallback: ['rovix-mono'] });

const description = 'Let your AI agents pay for APIs, AI models and tools with the stocks you hold on Base. You set the limits.';
export const metadata: Metadata = {
  metadataBase: new URL(SITE), title: { default: 'Rovix: pay with stock on Base', template: '%s | Rovix' }, description, applicationName: 'Rovix',
  // With no title here, each page is shared under its own. './' is the address of the page itself.
  alternates: { canonical: './' }, openGraph: { type: 'website', siteName: 'Rovix', url: './', images: [{ url: '/og.png', width: 1200, height: 630, alt: 'Rovix. Pay with stock. Keep the rest.' }] },
  twitter: { card: 'summary_large_image' }, icons: { icon: [{ url: '/icon.svg', type: 'image/svg+xml' }, { url: '/icon-192.png', sizes: '192x192' }], apple: '/apple-icon.png' },
};
/** Who runs the site and what it is called. Every page carries it. */
const about = { '@graph': [
  { '@type': 'Organization', '@id': `${SITE}/#rovix`, name: 'Rovix', url: SITE, logo: `${SITE}/logo.png`, sameAs: ['https://github.com/rovix-dev/rovix'] },
  { '@type': 'WebSite', '@id': `${SITE}/#site`, name: 'Rovix', url: SITE, description, inLanguage: 'en', publisher: { '@id': `${SITE}/#rovix` } },
] };
export const viewport: Viewport = { themeColor: '#0d0f13', width: 'device-width', initialScale: 1, viewportFit: 'cover' };

export default function Root({ children }: { children: React.ReactNode }) {
  return <html lang="en" className={`${display.variable} ${body.variable} ${mono.variable}`}><body><Facts data={about} /><a className="skip" href="#main">Skip to content</a>{children}</body></html>;
}
