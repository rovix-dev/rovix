// Checks the first-run setup page and the packages the site serves.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { parseEther, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { startChain, user, TestUSDC, RovixProtocolAbi } from '../tests/chain';

const c = await startChain({ port: 8545, blockTime: 1 }), admin = user(0), usdc = await c.deploy(admin, TestUSDC.abi, TestUSDC.bytecode), env = { ...process.env, NEXT_PUBLIC_ROVIX_CHAIN: '31337', NEXT_PUBLIC_ROVIX_LOCAL_RPC: c.rpcUrl, NEXT_PUBLIC_ROVIX_LOCAL_USDC: usdc, ROVIX_EMBEDDED_DB: mkdtempSync('/tmp/rovix-setup-') } as any;
execFileSync('node', ['node_modules/next/dist/bin/next', 'build'], { env, stdio: 'ignore' });
const web = spawn('node', ['node_modules/next/dist/bin/next', 'start', '-p', '3223'], { env, stdio: 'ignore' }), browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
let bad = 0; const check = (name: string, ok: boolean) => { console.log(ok ? '  ok' : '  XX', name); if (!ok) bad++; };
try {
  await new Promise((r) => setTimeout(r, 3500));
  // No wallet anywhere in this browser: the owner only has an address, and ETH they can send from somewhere else.
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }), page = await ctx.newPage(), OUT = '/tmp/rovix-setup'; mkdirSync(OUT, { recursive: true });
  const shot = (n: string) => page.screenshot({ path: `${OUT}/${n}.png`, fullPage: true });
  await page.goto('http://localhost:3223/app'); await page.getByRole('link', { name: 'Set up this site' }).click(); await page.getByLabel('This wallet will be the admin').waitFor(); await shot('1');
  await page.getByLabel('This wallet will be the admin').fill('0x123'); await page.getByText('That is not an address.').waitFor();
  await page.getByLabel('This wallet will be the admin').fill(admin.address); const block = await page.locator('pre').innerText(); await shot('2');
  check('no ETH is asked for until the settings are saved', await page.getByRole('button', { name: 'Copy address' }).count() === 0);
  await page.getByLabel('I have saved them').check(); await page.getByText('Waiting for it to arrive').waitFor();
  const vars = Object.fromEntries(block.split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2))), protocol = vars.NEXT_PUBLIC_ROVIX_PROTOCOL as Address, server = privateKeyToAccount(vars.ROVIX_OPERATOR_KEY as any).address;
  check('the address shown belongs to the saved key', (await page.locator('.addr').innerText()).trim() === server);
  // The phone drops the tab while its owner is in another app. The saved settings are enough to carry on.
  await page.reload(); await page.getByLabel('This wallet will be the admin').fill(admin.address); await page.getByText('I already started').click(); await page.getByLabel('Paste the settings you saved').fill(block); await page.getByText('Waiting for it to arrive').waitFor();
  check('a reloaded page carries on from the saved settings', (await page.locator('.addr').innerText()).trim() === server);
  await c.wait(await c.wallet(admin).sendTransaction({ to: server, value: parseEther('0.003') })); await page.getByText('0.003 ETH has arrived.').waitFor({ timeout: 30_000 }); await shot('3');
  // Too little ETH is explained, then real Base-like fees: 0.003 ETH has to be plenty.
  await c.test.setNextBlockBaseFeePerGas({ baseFeePerGas: 5_000_000_000n }); await new Promise((r) => setTimeout(r, 1200));
  await page.getByRole('button', { name: 'Switch it on' }).click(); await page.getByText('That is not quite enough ETH').waitFor({ timeout: 15_000 });
  await c.test.setBlockGasLimit({ gasLimit: 40_000_000n }); await c.test.setNextBlockBaseFeePerGas({ baseFeePerGas: 20_000_000n }); await new Promise((r) => setTimeout(r, 2500));
  await page.getByRole('button', { name: 'Switch it on' }).click(); await page.getByRole('heading', { name: '4. Redeploy' }).waitFor({ timeout: 30_000 }); await shot('4');
  check('the contracts are at the address saved beforehand', ((await c.pub.getCode({ address: protocol })) ?? '0x').length > 2);
  check('there is ETH left to pay for settlements', await c.pub.getBalance({ address: server }) > parseEther('0.0025'));
  const [money, boss] = await Promise.all([c.read<string>(protocol, RovixProtocolAbi, 'usdc'), c.read<string>(protocol, RovixProtocolAbi, 'owner')]);
  check('the setup page deploys working contracts', money.toLowerCase() === usdc.toLowerCase() && boss === admin.address);
  const { RovixSettlementAbi } = await import('../contracts/abi'); check('the generated operator key is approved', await c.read(await c.read(protocol, RovixProtocolAbi, 'settlement'), RovixSettlementAbi, 'isOperator', [privateKeyToAccount(vars.ROVIX_OPERATOR_KEY as any).address]));
  const dir = mkdtempSync('/tmp/rovix-sdk-'); execFileSync('npm', ['init', '-y'], { cwd: dir, stdio: 'ignore' }); execFileSync('npm', ['install', 'http://localhost:3223/sdk/rovix-sdk.tgz'], { cwd: dir, stdio: 'ignore' });
  check('the SDK installs from the site', execFileSync('node', ['--input-type=module', '-e', "import { Rovix, RovixProvider } from '@rovix/sdk'; console.log(typeof Rovix, typeof RovixProvider)"], { cwd: dir }).toString().trim() === 'function function');
  const mcp = spawn('npx', ['-y', 'http://localhost:3223/sdk/rovix-mcp.tgz'], { cwd: dir, stdio: ['pipe', 'pipe', 'ignore'] }); const answer = new Promise<string>((ok) => { mcp.stdout.once('data', (b) => ok(b.toString())); setTimeout(() => ok(''), 60_000); });
  mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } })}\n`); check('the MCP server runs from the site with npx', (await answer).includes('"rovix"')); mcp.kill();
} catch (e) { check((e as Error).message, false); for (const p of browser.contexts().flatMap((x) => x.pages())) console.log('on the page:', await p.locator('.err').allInnerTexts()); }
await browser.close(); web.kill(); c.stop(); process.exit(bad ? 1 : 0);
