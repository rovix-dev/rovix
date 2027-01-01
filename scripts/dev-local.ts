// A complete Rovix on your machine: a local chain, test USDC, the contracts and the website.
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { toHex } from 'viem';
import { startChain, deployProtocol, usd, user } from '../tests/chain';
import { TestStock, TestUSDC } from '../contracts/abi/test';
import { RovixSharesV2Abi } from '../contracts/abi';
import { RovixSharesV2Bytecode } from '../contracts/abi/bytecode';

const c = await startChain({ port: Number(process.env.CHAIN_PORT ?? 8545), blockTime: 1 });
const d = await deployProtocol(c);
await c.write(d.admin, d.usdc, TestUSDC.abi, 'mint', [user(2).address, usd(10_000)]); await c.write(d.admin, d.stock, TestStock.abi, 'mint', [user(2).address, 10n * 10n ** 8n]);
const shares = await c.deploy(d.admin, RovixSharesV2Abi, RovixSharesV2Bytecode, [d.protocol, [{ token: d.stock, pool: d.pool, feed: d.feed }]]);
rmSync('.data/local', { recursive: true, force: true });
const env = {
  ...process.env, NEXT_PUBLIC_ROVIX_CHAIN: '31337', NEXT_PUBLIC_ROVIX_PROTOCOL: d.protocol, NEXT_PUBLIC_ROVIX_LOCAL_RPC: c.rpcUrl, ROVIX_RPC_URL: c.rpcUrl, ROVIX_EMBEDDED_DB: '.data/local', DATABASE_URL: process.env.DATABASE_URL ?? '',
  ROVIX_OPERATOR_KEY: toHex(d.operator.getHdKey().privateKey!), CRON_SECRET: 'local', ROVIX_LOCAL_SHARES: shares, ROVIX_LOCAL_SHARES_VERSION: '2',
};
console.log(`\nLocal chain ${c.rpcUrl}\nProtocol    ${d.protocol}\nTest USDC   ${d.usdc}\nTest wallet ${user(2).address} (10,000 test USDC and 10 test NVDAc)\n            key ${toHex(user(2).getHdKey().privateKey!)}\n`);
const web = spawn('node', ['node_modules/next/dist/bin/next', process.argv[2] === 'start' ? 'start' : 'dev', '-p', process.env.PORT ?? '3000'], { env: env as any, stdio: 'inherit' });
const stop = () => { web.kill(); c.stop(); process.exit(); };
process.on('SIGINT', stop); process.on('SIGTERM', stop); web.on('exit', stop);
