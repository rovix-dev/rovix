// Rehearses the contracts on the real Base network without sending anything: deploys them,
// opens an account and pays a bill from every listed stock, through the real pools and feeds.
//   npx tsx scripts/check-base.ts [rpc url]
import { decodeErrorResult, encodeFunctionData, getAddress, numberToHex, parseAbi, toHex, zeroHash, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { RovixAccountAbi as A, RovixProtocolAbi as P, RovixSettlementAbi as S } from '../contracts/abi';
import { NETWORKS, STOCKS } from '../src/lib/network';
import { FACTORY, release } from '../src/server/release';

// A made-up admin, so the rehearsal never lands on the contracts that are already live.
const ADMIN = privateKeyToAccount(generatePrivateKey()).address, OPERATOR = '0x90c4761f5B05EE8D3563740fFe3d3e5FED5335dE' as Address, USDC = NETWORKS[8453].usdc!;
const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)']);
const URLS = process.argv[2] ? [process.argv[2]] : ['https://mainnet.base.org', 'https://base-rpc.publicnode.com', 'https://base.drpc.org'];
const r = release(USDC, ADMIN, OPERATOR), owner = privateKeyToAccount(generatePrivateKey()).address, agent = privateKeyToAccount(generatePrivateKey()), payee = privateKeyToAccount(generatePrivateKey()).address;
console.log('rehearsing at', r.address, 'init code', (r.data.length - 66) / 2, 'bytes');

type Call = { name: string; from: Address; to: Address; data: Hex; gas?: Hex };
async function simulate(calls: Call[]) {
  let last: unknown;
  for (const url of URLS) try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_simulateV1', params: [{ blockStateCalls: [{ stateOverrides: Object.fromEntries([owner, OPERATOR, payee, ...STOCKS.map((s) => s.pool)].map((a) => [a, { balance: toHex(10n ** 18n) }])), calls: calls.map(({ from, to, data, gas }) => ({ from, to, data, ...(gas ? { gas } : {}) })) }], validation: false }, 'latest'] }) });
    const j: any = await res.json();
    if (!j.result) throw new Error(`${url}: ${JSON.stringify(j.error).slice(0, 300)}`);
    return j.result[0].calls as { status: Hex; returnData: Hex; gasUsed: Hex; error?: any }[];
  } catch (e) { last = e; console.log('  could not use', url, (e as Error).message.slice(0, 200)); }
  throw last;
}
const why = (d?: Hex) => { try { return decodeErrorResult({ abi: A as any, data: d! }).errorName; } catch { return d?.slice(0, 74) ?? 'no reason'; } };
const act = (name: string, from: Address, to: Address, abi: any, functionName: string, args: unknown[], gas?: number): Call => ({ name, from, to, data: encodeFunctionData({ abi, functionName, args }), ...(gas ? { gas: numberToHex(gas) } : {}) });

const deploy: Call[] = [{ name: 'deploy', from: OPERATOR, to: FACTORY, data: r.data, gas: numberToHex(16_000_000) }, act('open account', owner, r.address, P, 'createAccount', [], 1_000_000), act('account address', owner, r.address, P, 'accountsOpenedBy', [owner]), act('settlement', owner, r.address, P, 'settlement', []), act('revenue', owner, r.address, P, 'revenue', [])];
const first = await simulate(deploy); let bad = 0;
first.forEach((x, i) => { if (x.status !== '0x1') { bad++; console.log('XX', deploy[i].name, why(x.returnData), x.error); } }); if (bad) process.exit(1);
console.log('ok deployed, gas', Number(first[0].gasUsed), '| opened an account, gas', Number(first[1].gasUsed));
const at = (h: Hex) => getAddress(`0x${h.slice(-40)}`), account = at(first[2].returnData), settlement = at(first[3].returnData), revenue = at(first[4].returnData);

const usd = (n: number) => BigInt(Math.round(n * 1e6)), deadline = BigInt(Math.floor(Date.now() / 1000) + 3000);
for (const s of STOCKS) {
  const m = { agentId: 1n, payee, amount: usd(20), maxFee: usd(0.3), nonce: 9n, deadline, ref: zeroHash }, stock = getAddress(s.token), units = 1n * 10n ** 8n;
  const signature = await agent.signTypedData({ domain: { name: 'Rovix Account', version: '1', chainId: 8453, verifyingContract: account }, primaryType: 'StockPayment', message: { ...m, stock, maxIn: units },
    types: { StockPayment: [{ name: 'agentId', type: 'uint256' }, { name: 'payee', type: 'address' }, { name: 'amount', type: 'uint256' }, { name: 'maxFee', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }, { name: 'ref', type: 'bytes32' }, { name: 'stock', type: 'address' }, { name: 'maxIn', type: 'uint256' }] } });
  const calls = [...deploy.slice(0, 2), act('fund with stock', s.pool, s.token, erc20, 'transfer', [account, units], 500_000), act('fund with USDC', STOCKS[0].pool, USDC, erc20, 'transfer', [account, usd(10)], 500_000),
    act('add agent', owner, account, A, 'createAgent', [agent.address, { perPayment: usd(100), daily: usd(500), monthly: usd(5000), approvedPayeesOnly: false, modelsDaily: usd(500) }, usd(5), []], 1_000_000), act('allow stock', owner, account, A, 'setStockBudget', [1n, stock, units], 300_000),
    act('pay with stock', OPERATOR, settlement, S, 'settle', [[{ account, payment: m, fee: m.maxFee, signature, stock, maxIn: units }]], 3_000_000), act('charge for models', OPERATOR, settlement, S, 'chargeModels', [[{ account, agentId: 1n, amount: usd(1), nonce: 10n }]], 1_000_000),
    act('payee has', owner, USDC, erc20, 'balanceOf', [payee]), act('stock left', owner, stock, erc20, 'balanceOf', [account]), act('account has', owner, USDC, erc20, 'balanceOf', [account]), act('revenue has', owner, USDC, erc20, 'balanceOf', [revenue])];
  const out = await simulate(calls), n = (i: number) => BigInt(out[i].returnData || '0x0');
  const failed = out.findIndex((x) => x.status !== '0x1');
  const fine = failed < 0 && n(8) === usd(20) && n(10) === usd(9) && n(11) === usd(1.3);
  if (!fine) bad++;
  console.log(fine ? 'ok' : 'XX', s.symbol.padEnd(7), failed >= 0 ? `${calls[failed].name}: ${why(out[failed].returnData)}` : `payee $${Number(n(8)) / 1e6}, sold ${Number(units - n(9)) / 1e8} for $20.30, $${(20.3 / (Number(units - n(9)) / 1e8)).toFixed(2)} each, gas ${Number(out[6].gasUsed)}${fine ? '' : ' (numbers are off)'}`);
  await new Promise((ok) => setTimeout(ok, 1500));
}
if (bad) { console.log(`${bad} problem(s)`); process.exit(1); }
console.log('Everything works on Base');
