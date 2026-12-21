// Checks the first-run setup page and the packages the site serves.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { createWalletClient, http, numberToHex, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { startChain, user, TestUSDC, RovixProtocolAbi } from '../tests/chain';

const c = await startChain({ port: 8545, blockTime: 1 }), admin = user(0), usdc = await c.deploy(admin, TestUSDC.abi, TestUSDC.bytecode), env = { ...process.env, NEXT_PUBLIC_ROVIX_CHAIN: '31337', NEXT_PUBLIC_ROVIX_LOCAL_RPC: c.rpcUrl, NEXT_PUBLIC_ROVIX_LOCAL_USDC: usdc, ROVIX_EMBEDDED_DB: mkdtempSync('/tmp/rovix-setup-') } as any;
execFileSync('node', ['node_modules/next/dist/bin/next', 'build'], { env, stdio: 'ignore' });
const web = spawn('node', ['node_modules/next/dist/bin/next', 'start', '-p', '3223'], { env, stdio: 'ignore' }), browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
let bad = 0; const check = (name: string, ok: boolean) => { console.log(ok ? '  ok' : '  XX', name); if (!ok) bad++; };
try {
  await new Promise((r) => setTimeout(r, 3500));
  const ctx = await browser.newContext(), w = createWalletClient({ account: admin, chain: c.chain, transport: http(c.rpcUrl) });
  await ctx.exposeFunction('__wallet', async (m: string, p: any[]) => m === 'eth_accounts' || m === 'eth_requestAccounts' ? [admin.address] : m === 'eth_chainId' ? numberToHex(31337) : m === 'eth_sendTransaction' ? w.sendTransaction({ to: p[0].to, data: p[0].data, value: p[0].value ? BigInt(p[0].value) : undefined } as any) : c.pub.request({ method: m, params: p } as any));
  await ctx.addInitScript({ content: 'window.ethereum = { request: (a) => window.__wallet(a.method, a.params || []), on() {}, removeListener() {} };' });
  const page = await ctx.newPage(); await page.goto('http://localhost:3223/app'); await page.getByRole('link', { name: 'Set up this site' }).click();
  await page.getByRole('button', { name: 'Wallet in this browser' }).click(); await page.getByRole('button', { name: 'Deploy contracts' }).click(); await page.getByText('Deployed at').waitFor({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Send 0.005 ETH' }).click(); await page.getByText('It has 0.005 ETH.').waitFor({ timeout: 30_000 });
  const vars = Object.fromEntries((await page.locator('pre').innerText()).split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2))), protocol = vars.NEXT_PUBLIC_ROVIX_PROTOCOL as Address;
  const [money, boss] = await Promise.all([c.read<string>(protocol, RovixProtocolAbi, 'usdc'), c.read<string>(protocol, RovixProtocolAbi, 'owner')]);
  check('the setup page deploys working contracts', money.toLowerCase() === usdc.toLowerCase() && boss === admin.address);
  const { RovixSettlementAbi } = await import('../contracts/abi'); check('the generated operator key is approved', await c.read(await c.read(protocol, RovixProtocolAbi, 'settlement'), RovixSettlementAbi, 'isOperator', [privateKeyToAccount(vars.ROVIX_OPERATOR_KEY as any).address]));
  const dir = mkdtempSync('/tmp/rovix-sdk-'); execFileSync('npm', ['init', '-y'], { cwd: dir, stdio: 'ignore' }); execFileSync('npm', ['install', 'http://localhost:3223/sdk/rovix-sdk.tgz'], { cwd: dir, stdio: 'ignore' });
  check('the SDK installs from the site', execFileSync('node', ['--input-type=module', '-e', "import { Rovix, RovixProvider } from '@rovix/sdk'; console.log(typeof Rovix, typeof RovixProvider)"], { cwd: dir }).toString().trim() === 'function function');
  const mcp = spawn('npx', ['-y', 'http://localhost:3223/sdk/rovix-mcp.tgz'], { cwd: dir, stdio: ['pipe', 'pipe', 'ignore'] }); const answer = new Promise<string>((ok) => { mcp.stdout.once('data', (b) => ok(b.toString())); setTimeout(() => ok(''), 60_000); });
  mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } })}\n`); check('the MCP server runs from the site with npx', (await answer).includes('"rovix"')); mcp.kill();
} catch (e) { check((e as Error).message, false); }
await browser.close(); web.kill(); c.stop(); process.exit(bad ? 1 : 0);
