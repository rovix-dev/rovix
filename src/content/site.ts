/** Where this site is served from, for code samples people copy. */
export const SITE = (process.env.NEXT_PUBLIC_SITE_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : 'http://localhost:3000')).replace(/\/$/, '');

import { version } from '../../packages/sdk/package.json';
/** The link to a package has its version in it, and what is behind it never changes. */
export const packed = (name: 'sdk' | 'mcp') => `/sdk/rovix-${name}-${version}.tgz`;
