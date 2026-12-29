/** Where this site is served from, for code samples people copy. */
export const SITE = (process.env.NEXT_PUBLIC_SITE_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : 'http://localhost:3000')).replace(/\/$/, '');

import { version } from '../../packages/sdk/package.json';
/** The link to a package has its version in it, and what is behind it never changes. */
export const packed = (name: 'sdk' | 'mcp') => `/sdk/rovix-${name}-${version}.tgz`;

/**
 * $ROVIX on Base, read from the chain on 29 December 2026. This is only what the site shows. Fee
 * discounts read ROVIX_TOKEN_ADDRESS and ROVIX_TOKEN_TIERS on the server, and stay off until both are set.
 */
export const ROVIX = { address: '0x3F0cFcc1A9BC963279F9EdF23EBDfe9aE024cCCC', short: '0x3F0c\u2026cCCC' } as const;
