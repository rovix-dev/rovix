import { concatHex, encodeDeployData, getAddress, getContractAddress, keccak256, padHex, type Address, type Hex } from 'viem';
import { RovixProtocolAbi } from '@contracts/abi';
import { RovixProtocolBytecode } from '@contracts/abi/bytecode';
import { STOCKS } from '@/lib/network';

/** The deterministic deployer that exists at this address on every chain, Base included. */
export const FACTORY = '0x4e59b44847b379578588920cA78FbF26c0B4956C' as Address;
const SALT = padHex('0x02', { size: 32 });

/** Everything version two needs, and the one address it can land on. Same inputs, same address, whoever sends it. */
export function release(usdc: Address, admin: Address, operator: Address): { address: Address; data: Hex } {
  const init = encodeDeployData({ abi: RovixProtocolAbi, bytecode: RovixProtocolBytecode, args: [usdc, admin, operator, STOCKS.map(({ token, pool, feed }) => ({ token: getAddress(token), pool: getAddress(pool), feed: getAddress(feed) }))] });
  return { address: getContractAddress({ opcode: 'CREATE2', from: FACTORY, salt: SALT, bytecodeHash: keccak256(init) }), data: concatHex([SALT, init]) };
}
