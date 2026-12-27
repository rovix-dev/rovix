import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import {
  createPublicClient, createWalletClient, createTestClient, http, defineChain, decodeEventLog, BaseError, ContractFunctionRevertedError,
  type Abi, type Address, type Hex, type Hash,
} from 'viem';
import { mnemonicToAccount, type PrivateKeyAccount, type HDAccount } from 'viem/accounts';
import { RovixProtocolAbi, RovixAccountAbi, RovixReserveAbi, RovixSettlementAbi, RovixRevenueAbi } from '../contracts/abi';
import { RovixProtocolBytecode } from '../contracts/abi/bytecode';
import { TestFeed, TestPool, TestStock, TestUSDC } from '../contracts/abi/test';

const MNEMONIC = 'test test test test test test test test test test test junk';
export const user = (i: number) => mnemonicToAccount(MNEMONIC, { addressIndex: i });
export const usd = (n: number) => BigInt(Math.round(n * 1e6));

const freePort = () => new Promise<number>((ok) => { const s = createServer().listen(0, () => { const p = (s.address() as any).port; s.close(() => ok(p)); }); });

export async function startChain(opts: { port?: number; blockTime?: number } = {}) {
  const port = opts.port ?? (await freePort());
  const args = ['node_modules/@foundry-rs/anvil/bin.mjs', '--port', String(port), '--chain-id', '31337', '--silent', '--accounts', '20'];
  if (opts.blockTime) args.push('--block-time', String(opts.blockTime));
  const proc: ChildProcess = spawn('node', args, { stdio: 'ignore', detached: true });
  const rpcUrl = `http://127.0.0.1:${port}`;
  const chain = defineChain({ id: 31337, name: 'Local', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });
  const pub = createPublicClient({ chain, transport: http(rpcUrl), pollingInterval: 50, cacheTime: 0 });
  const test = createTestClient({ chain, transport: http(rpcUrl), mode: 'anvil' });
  for (let i = 0; ; i++) { try { await pub.getChainId(); break; } catch (e) { if (i > 100) throw e; await new Promise((r) => setTimeout(r, 100)); } }

  type Signer = HDAccount | PrivateKeyAccount;
  const wallet = (account: Signer) => createWalletClient({ account, chain, transport: http(rpcUrl) });
  const wait = async (hash: Hash) => { const r = await pub.waitForTransactionReceipt({ hash }); if (r.status !== 'success') throw new Error('reverted ' + hash); return r; };
  const deploy = async (from: Signer, abi: Abi | readonly unknown[], bytecode: Hex, args: unknown[] = []) =>
    (await wait(await wallet(from).deployContract({ abi: abi as Abi, bytecode, args } as any))).contractAddress!;
  const write = async (from: Signer, address: Address, abi: Abi | readonly unknown[], functionName: string, args: unknown[] = []) => {
    // Simulate first so a revert surfaces with its error name.
    await pub.simulateContract({ account: from, address, abi: abi as Abi, functionName, args });
    return wait(await wallet(from).writeContract({ address, abi: abi as Abi, functionName, args } as any));
  };
  const read = <T = any>(address: Address, abi: Abi | readonly unknown[], functionName: string, args: unknown[] = []) =>
    pub.readContract({ address, abi: abi as Abi, functionName, args }) as Promise<T>;

  return { port, rpcUrl, chain, pub, test, wallet, wait, deploy, write, read, stop: () => { try { process.kill(-proc.pid!); } catch {} } };
}
export type Chain = Awaited<ReturnType<typeof startChain>>;

export async function deployProtocol(c: Chain, admin = user(0), operator = user(1)) {
  const usdc = await c.deploy(admin, TestUSDC.abi, TestUSDC.bytecode);
  // One stock at $150, with a pool that holds plenty of USDC and a fresh price.
  const stock = await c.deploy(admin, TestStock.abi, TestStock.bytecode), feed = await c.deploy(admin, TestFeed.abi, TestFeed.bytecode);
  const pool = await c.deploy(admin, TestPool.abi, TestPool.bytecode, [usdc, stock, usdc]), PRICE = 150n * 10n ** 8n;
  await c.write(admin, usdc, TestUSDC.abi, 'mint', [pool, usd(1_000_000)]); await c.write(admin, pool, TestPool.abi, 'set', [PRICE, false]);
  await c.write(admin, feed, TestFeed.abi, 'set', [PRICE, (await c.pub.getBlock()).timestamp]);
  const protocol = await c.deploy(admin, RovixProtocolAbi, RovixProtocolBytecode, [usdc, admin.address, operator.address, [{ token: stock, pool, feed }]]);
  const at = (fn: string) => c.read<Address>(protocol, RovixProtocolAbi, fn);
  const [settlement, reserve, revenue, stocks] = await Promise.all([at('settlement'), at('reserve'), at('revenue'), at('stocks')]);
  return { usdc, protocol, settlement, reserve, revenue, stocks, stock, feed, pool, admin, operator };
}
export type Deployment = Awaited<ReturnType<typeof deployProtocol>>;

export async function openAccount(c: Chain, d: Deployment, owner: HDAccount | PrivateKeyAccount, fund = usd(1000)) {
  const r = await c.write(owner, d.protocol, RovixProtocolAbi, 'createAccount');
  let account!: Address;
  for (const l of r.logs) { try { const e: any = decodeEventLog({ abi: RovixProtocolAbi, ...l }); if (e.eventName === 'AccountCreated') account = e.args.account; } catch {} }
  if (fund) await c.write(d.admin, d.usdc, TestUSDC.abi, 'mint', [account, fund]);
  return account;
}

export const events = (r: { logs: any[] }, ...abis: readonly (readonly unknown[])[]) =>
  r.logs.flatMap((l) => { for (const abi of abis) { try { return [decodeEventLog({ abi: abi as Abi, ...l }) as any]; } catch {} } return []; });

export async function revertName(p: Promise<unknown>): Promise<string> {
  try { await p; } catch (e) {
    const r = e instanceof BaseError ? (e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null) : null;
    return r?.data?.errorName ?? r?.reason ?? (e as Error).message;
  }
  return 'DID NOT REVERT';
}

export const paymentTypes = { Payment: [
  { name: 'agentId', type: 'uint256' }, { name: 'payee', type: 'address' }, { name: 'amount', type: 'uint256' }, { name: 'maxFee', type: 'uint256' },
  { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }, { name: 'ref', type: 'bytes32' } ] } as const;
export const stockPaymentTypes = { StockPayment: [...paymentTypes.Payment, { name: 'stock', type: 'address' }, { name: 'maxIn', type: 'uint256' }] } as const;
export const voucherTypes = { Voucher: [
  { name: 'holder', type: 'address' }, { name: 'signer', type: 'address' }, { name: 'payee', type: 'address' }, { name: 'amount', type: 'uint256' }, { name: 'fee', type: 'uint256' } ] } as const;
export { RovixProtocolAbi, RovixAccountAbi, RovixReserveAbi, RovixSettlementAbi, RovixRevenueAbi, TestFeed, TestPool, TestStock, TestUSDC };
