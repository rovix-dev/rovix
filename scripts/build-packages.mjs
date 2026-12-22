// Builds the SDK and MCP server, and packs both so the website can serve them.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, renameSync, rmSync } from 'node:fs';
const root = new URL('..', import.meta.url).pathname;
process.chdir(root);
for (const p of ['sdk', 'mcp']) rmSync(`packages/${p}/dist`, { recursive: true, force: true });
// The packages are served by the site itself, so they can already know its address.
const site = (process.env.NEXT_PUBLIC_SITE_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '')).replace(/\/$/, ''), define = { ROVIX_DEFAULT_URL: JSON.stringify(site) };
await build({ entryPoints: ['packages/sdk/src/index.ts', 'packages/sdk/src/node.ts'], outdir: 'packages/sdk/dist', bundle: true, splitting: true, format: 'esm', target: 'es2022', define, external: ['viem', 'viem/*', 'node:*'] });
execFileSync('node', ['node_modules/typescript/bin/tsc', '-p', 'packages/sdk'], { stdio: 'inherit' });
await build({ entryPoints: ['packages/mcp/src/index.ts'], outfile: 'packages/mcp/dist/index.js', bundle: true, format: 'esm', platform: 'node', target: 'node20', banner: { js: '#!/usr/bin/env node' }, define, alias: { '@rovix/sdk/node': './packages/sdk/src/node.ts', '@rovix/sdk': './packages/sdk/src/index.ts' }, external: ['viem', 'viem/*', 'zod', '@modelcontextprotocol/*'] });
chmodSync('packages/mcp/dist/index.js', 0o755);
mkdirSync('public/sdk', { recursive: true });
for (const p of ['sdk', 'mcp']) {
  const [{ filename }] = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', '../../public/sdk'], { cwd: `packages/${p}` }));
  renameSync(`public/sdk/${filename}`, `public/sdk/rovix-${p}.tgz`);
}
console.log('packed public/sdk/rovix-sdk.tgz and rovix-mcp.tgz');
