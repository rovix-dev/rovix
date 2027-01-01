// Publishes the source of every live contract through Sourcify, which Blockscout and others read,
// so anyone can check what is running. Needs no account and sends nothing to the chain.
//   npx tsx scripts/verify-source.ts
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createPublicClient, http, type Address } from 'viem';
import { base } from 'viem/chains';
import { RovixDeskAbi, RovixProtocolAbi as P, RovixSharesAbi, RovixTradeAbi as T } from '../contracts/abi';
import { EARN, RELEASE, SHARES, TRADE } from '../src/lib/network';

const root = join(import.meta.dirname, '..'), read = (p: string) => readFileSync(p.startsWith('contracts/') ? join(root, p) : join(root, 'node_modules', p), 'utf8'), pub = createPublicClient({ chain: base, transport: http('https://mainnet.base.org', { retryCount: 5, retryDelay: 800 }) });
const version = 'v' + createRequire(import.meta.url)('solc/package.json').version, full = (createRequire(import.meta.url)('solc').version() as string).replace('.Emscripten.clang', '');
const settings = { evmVersion: 'cancun', optimizer: { enabled: true, runs: 2000 }, metadata: { bytecodeHash: 'none' }, outputSelection: { '*': { '*': ['abi', 'evm.bytecode', 'evm.deployedBytecode'] } } };
function input(file: string) { const sources: Record<string, { content: string }> = {}, take = (p: string) => { if (sources[p]) return; const content = read(p); sources[p] = { content }; for (const m of content.matchAll(/from "([^"]+)"/g)) take(m[1].startsWith('.') ? join(p, '..', m[1]) : m[1]); }; take(file); return { language: 'Solidity', sources, settings }; }
const get = (address: Address, abi: any, functionName: string) => pub.readContract({ address, abi, functionName }) as Promise<Address>, p = RELEASE.current, t = TRADE.address;
const all: [string, Address][] = [['RovixProtocol', p], ['RovixAccount', await get(p, P, 'accountImplementation')], ['RovixSettlement', await get(p, P, 'settlement')], ['RovixReserve', await get(p, P, 'reserve')], ['RovixRevenue', await get(p, P, 'revenue')], ['RovixStocks', await get(p, P, 'stocks')], ['RovixEarn', EARN.address], ['RovixTrade', t], ['RovixDesk', await get(t, T, 'deskImplementation')], ['RovixMarkets', await get(t, T, 'markets')], [SHARES.version === 2 ? 'RovixSharesV2' : 'RovixShares', SHARES.address as Address], [SHARES.version === 2 ? 'RovixVaultV2' : 'RovixVault', await get(SHARES.address as Address, RovixSharesAbi, 'vaultImplementation')]]; void RovixDeskAbi; void version;
const S = 'https://sourcify.dev/server/v2'; let bad = 0;
for (const [name, address] of all) {
  const have = async () => ((await (await fetch(`${S}/contract/8453/${address}`)).json().catch(() => null)) as any)?.runtimeMatch ?? null; let match = await have();
  if (!match) {
    const r = await fetch(`${S}/verify/8453/${address}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ stdJsonInput: input(`contracts/src/${name}.sol`), compilerVersion: full, contractIdentifier: `contracts/src/${name}.sol:${name}` }) }), j: any = await r.json().catch(() => null);
    if (!j?.verificationId) { console.log('XX', name, address, r.status, JSON.stringify(j)?.slice(0, 300)); bad++; continue; }
    let last: any; for (let i = 0; i < 40; i++) { await new Promise((ok) => setTimeout(ok, 3000)); last = await (await fetch(`${S}/verify/${j.verificationId}`)).json().catch(() => null); if (last?.isJobCompleted) break; } match = await have(); if (!match) { console.log('XX', name, address, JSON.stringify(last?.error ?? last)?.slice(0, 400)); bad++; continue; }
  }
  console.log('ok', name.padEnd(16), address, match);
}
if (bad) process.exit(1); console.log('Anyone can read the source of every contract');
