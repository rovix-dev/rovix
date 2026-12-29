import type { NextConfig } from 'next';

const dev = process.env.NODE_ENV !== 'production';
/** Only a copy that runs against a chain on the same machine has any reason to talk to it. */
const local = dev || process.env.NEXT_PUBLIC_ROVIX_CHAIN === '31337';
const csp = [
  "default-src 'self'", `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ''}`, "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob: https:", "font-src 'self' https://fonts.reown.com",
  `connect-src 'self' https: wss:${local ? ' http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*' : ''}`, "frame-src 'self' https://keys.coinbase.com https://verify.walletconnect.com https://verify.walletconnect.org", "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'", "object-src 'none'",
].join('; ');

/** Pages are for this site alone. Without this, the host tells browsers that any site may read them. */
const home = (process.env.NEXT_PUBLIC_SITE_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : 'http://localhost:3000')).replace(/\/$/, '');

export default {
  poweredByHeader: false,
  agentRules: false,
  experimental: { agentUpgrade: false },
  serverExternalPackages: ['@electric-sql/pglite', 'pg'],
  redirects: async () => [{ source: '/docs/tokenized-assets', destination: '/docs/stocks', permanent: true }],
  headers: async () => [
    { source: '/:path*', headers: [
      { key: 'content-security-policy', value: csp }, { key: 'x-content-type-options', value: 'nosniff' }, { key: 'referrer-policy', value: 'strict-origin-when-cross-origin' },
      { key: 'permissions-policy', value: 'camera=(), microphone=(), geolocation=()' }, { key: 'strict-transport-security', value: 'max-age=31536000; includeSubDomains' },
      // The Base smart wallet opens in a popup and has to be able to answer back.
      { key: 'cross-origin-opener-policy', value: 'same-origin-allow-popups' },
    ] },
    // Every page, and none of the APIs or files, which look after this themselves.
    { source: '/((?!api/|v1/|mcp|oauth/|_next/|sdk/|\\.well-known/)[^.]*)', headers: [{ key: 'access-control-allow-origin', value: home }] },
  ],
} satisfies NextConfig;
