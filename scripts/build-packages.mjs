// Builds the SDK and MCP server, and packs both so the website can serve them.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
const root = new URL('..', import.meta.url).pathname;
process.chdir(root);

// A version is a promise that what is behind its link never changes, or saved installs break. So
// each one is written down with a fingerprint of its code, and changed code needs a new number.
const version = JSON.parse(readFileSync('packages/sdk/package.json', 'utf8')).version, known = JSON.parse(readFileSync('packages/released.json', 'utf8')), print = createHash('sha256');
if (JSON.parse(readFileSync('packages/mcp/package.json', 'utf8')).version !== version) throw new Error('The SDK and the MCP server share one version number.');
for (const p of ['sdk', 'mcp']) { for (const f of readdirSync(`packages/${p}/src`).sort()) print.update(f).update(readFileSync(`packages/${p}/src/${f}`)); print.update(readFileSync(`packages/${p}/package.json`)).update(readFileSync(`packages/${p}/README.md`)); }
const now = print.digest('hex');
if (!known[version]) { if (process.env.CI || process.env.VERCEL) throw new Error(`Version ${version} is not in packages/released.json. Run npm run packages:build and commit it.`); known[version] = now; writeFileSync('packages/released.json', JSON.stringify(known, null, 2) + '\n'); }
else if (known[version] !== now) throw new Error(`The packages changed after version ${version} was released. Give both package.json files a new version.`);

for (const p of ['sdk', 'mcp']) rmSync(`packages/${p}/dist`, { recursive: true, force: true });
// The packages are served by the site itself, so they can already know its address.
const site = (process.env.NEXT_PUBLIC_SITE_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '')).replace(/\/$/, ''), define = { ROVIX_DEFAULT_URL: JSON.stringify(site), ROVIX_VERSION: JSON.stringify(version) };
await build({ entryPoints: ['packages/sdk/src/index.ts', 'packages/sdk/src/node.ts'], outdir: 'packages/sdk/dist', bundle: true, splitting: true, format: 'esm', target: 'es2022', define, external: ['viem', 'viem/*', 'node:*'] });
execFileSync('node', ['node_modules/typescript/bin/tsc', '-p', 'packages/sdk'], { stdio: 'inherit' });
await build({ entryPoints: ['packages/mcp/src/index.ts'], outfile: 'packages/mcp/dist/index.js', bundle: true, format: 'esm', platform: 'node', target: 'node20', banner: { js: '#!/usr/bin/env node' }, define, alias: { '@rovix/sdk/node': './packages/sdk/src/node.ts', '@rovix/sdk': './packages/sdk/src/index.ts' }, external: ['viem', 'viem/*', 'zod', '@modelcontextprotocol/*'] });
chmodSync('packages/mcp/dist/index.js', 0o755);
rmSync('public/sdk', { recursive: true, force: true }); mkdirSync('public/sdk', { recursive: true });
// Earlier versions stay where they were, byte for byte. Save the live files in packages/archive before giving a new number.
for (const v of Object.keys(known)) if (v !== version) for (const p of ['sdk', 'mcp']) copyFileSync(`packages/archive/rovix-${p}-${v}.tgz`, `public/sdk/rovix-${p}-${v}.tgz`);
for (const p of ['sdk', 'mcp']) {
  const [{ filename }] = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', '../../public/sdk'], { cwd: `packages/${p}` }));
  // The link without a number always has the newest, for trying it out.
  renameSync(`public/sdk/${filename}`, `public/sdk/rovix-${p}-${version}.tgz`); copyFileSync(`public/sdk/rovix-${p}-${version}.tgz`, `public/sdk/rovix-${p}.tgz`);
}
console.log(`packed the SDK and the MCP server, version ${version}`);
