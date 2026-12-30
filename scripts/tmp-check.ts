import { createPublicClient, http, parseAbiItem, decodeEventLog, parseAbi, getAddress } from 'viem';
import { base } from 'viem/chains';
import { SHARES, RELEASE } from '../src/lib/network';
import { RovixSharesAbi } from '../contracts/abi';
const pub = createPublicClient({ chain: base, transport: http('https://mainnet.base.org', { retryCount: 6, retryDelay: 900 }) }), USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const top = await pub.getBlockNumber(); console.log('OUT gas price', Number(await pub.getGasPrice()) / 1e9, 'gwei', 'block', top);
const eth: any = await pub.readContract({ address: '0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70', abi: parseAbi(['function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)']), functionName: 'latestRoundData' }); const px = Number(eth[1]) / 1e8; console.log('OUT ETH', px);
let logs: any[] = []; for (let to = top; to > top - 9000n && logs.length < 8; to -= 1500n) logs.push(...await pub.getContractEvents({ address: SHARES.address, abi: RovixSharesAbi, fromBlock: to - 1499n, toBlock: to }));
const signers = new Set<string>();
for (const l of logs) { const r: any = await pub.getTransactionReceipt({ hash: l.transactionHash }); const wei = r.gasUsed * r.effectiveGasPrice + BigInt(r.l1Fee ?? 0); console.log('OUT', l.eventName, l.transactionHash, 'gas', r.gasUsed, 'cost $', (Number(wei) / 1e18 * px).toFixed(5), 'from', r.from.slice(0, 8), JSON.stringify(l.args, (_, v) => typeof v === 'bigint' ? v.toString() : v)); if (l.args.payee) signers.add(l.args.payee); }
for (const s of signers) { console.log('OUT holder', s, 'usdc', await pub.readContract({ address: USDC, abi: parseAbi(['function balanceOf(address) view returns (uint256)']), functionName: 'balanceOf', args: [s as any] }));
  for (let to = top; to > top - 9000n; to -= 1500n) for (const t of await pub.getLogs({ address: USDC, event: parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)'), args: { from: s as any }, fromBlock: to - 1499n, toBlock: to })) { const r = await pub.getTransactionReceipt({ hash: t.transactionHash }); console.log('OUT sent', t.args.value, 'to', t.args.to, t.transactionHash, 'gas', r.gasUsed, 'to contract', r.to); } }
