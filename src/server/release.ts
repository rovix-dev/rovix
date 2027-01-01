import { concatHex, encodeDeployData, getAddress, getContractAddress, keccak256, padHex, type Address, type Hex } from 'viem';
import { RovixEarnAbi, RovixProtocolAbi, RovixSharesAbi, RovixSharesV2Abi, RovixTradeAbi } from '@contracts/abi';
import { RovixEarnBytecode, RovixProtocolBytecode, RovixSharesBytecode, RovixSharesV2Bytecode, RovixTradeBytecode } from '@contracts/abi/bytecode';
import { SHARE_STOCKS, SHARES, STOCKS, TRADE } from '@/lib/network';
import { MARKETS } from '@/lib/trading';

/** The deterministic deployer that exists at this address on every chain, Base included. */
export const FACTORY = '0x4e59b44847b379578588920cA78FbF26c0B4956C' as Address;
const SALT = padHex('0x02', { size: 32 });

/** Everything version two needs, and the one address it can land on. Same inputs, same address, whoever sends it. */
/** Crypto feeds update every few minutes, so an hour is already old. Stock feeds rest over long weekends. */
export function tradeRelease(protocol: Address): { address: Address; data: Hex } {
  const list = MARKETS.map((m) => ({ token: getAddress(m.token), pool: getAddress(m.pool), feed: getAddress(m.feed), maxAge: m.kind === 'stock' ? 4 * 86_400 : 3600 }));
  const init = encodeDeployData({ abi: RovixTradeAbi, bytecode: RovixTradeBytecode, args: [getAddress(protocol), list, TRADE.mostPerDesk] });
  return { address: getContractAddress({ opcode: 'CREATE2', from: FACTORY, salt: SALT, bytecodeHash: keccak256(init) }), data: concatHex([SALT, init]) };
}
export function earnRelease(protocol: Address, vault: Address): { address: Address; data: Hex } {
  const init = encodeDeployData({ abi: RovixEarnAbi, bytecode: RovixEarnBytecode, args: [getAddress(protocol), getAddress(vault)] });
  return { address: getContractAddress({ opcode: 'CREATE2', from: FACTORY, salt: SALT, bytecodeHash: keccak256(init) }), data: concatHex([SALT, init]) };
}
export function sharesRelease(protocol: Address, version: 1 | 2 = SHARES.version): { address: Address; data: Hex } {
  const init = encodeDeployData({ abi: version === 2 ? RovixSharesV2Abi : RovixSharesAbi, bytecode: version === 2 ? RovixSharesV2Bytecode : RovixSharesBytecode, args: [getAddress(protocol), SHARE_STOCKS.map(({ token, pool, feed }) => ({ token: getAddress(token), pool: getAddress(pool), feed: getAddress(feed) }))] });
  return { address: getContractAddress({ opcode: 'CREATE2', from: FACTORY, salt: SALT, bytecodeHash: keccak256(init) }), data: concatHex([SALT, init]) };
}
export function release(usdc: Address, admin: Address, operator: Address): { address: Address; data: Hex } {
  const init = encodeDeployData({ abi: RovixProtocolAbi, bytecode: RovixProtocolBytecode, args: [usdc, admin, operator, STOCKS.map(({ token, pool, feed }) => ({ token: getAddress(token), pool: getAddress(pool), feed: getAddress(feed) }))] });
  return { address: getContractAddress({ opcode: 'CREATE2', from: FACTORY, salt: SALT, bytecodeHash: keccak256(init) }), data: concatHex([SALT, init]) };
}
