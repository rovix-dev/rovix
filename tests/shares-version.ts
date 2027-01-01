import * as abi from '../contracts/abi';
import * as code from '../contracts/abi/bytecode';
/** The live stock contract and the next one have to do everything the same, so the same tests run on both. */
export const NEXT = process.env.TEST_SHARES === '2';
export const H = (NEXT ? abi.RovixSharesV2Abi : abi.RovixSharesAbi) as typeof abi.RovixSharesAbi, K = (NEXT ? abi.RovixVaultV2Abi : abi.RovixVaultAbi) as typeof abi.RovixVaultAbi, SharesBytecode = NEXT ? code.RovixSharesV2Bytecode : code.RovixSharesBytecode;
