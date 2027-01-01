import type { Address } from 'viem';

export interface Network {
  id: number; name: string; usdc: Address | null; explorer: string | null; rpcUrl: string; confirmations: number; testnet: boolean;
  /** Free endpoints that answer event queries, with the most blocks each allows at once. Base's own refuses them all. */
  logUrls: [string, number][];
  /** USDC's EIP-712 name differs between Base and Base Sepolia. */
  usdcName: string;
}

/** USDC addresses are Circle's published deployments. Base makes five blocks a second, so 15 confirmations is three seconds. */
export const NETWORKS: Record<number, Network> = {
  8453: { id: 8453, name: 'Base', usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', explorer: 'https://basescan.org', rpcUrl: 'https://mainnet.base.org', confirmations: 15, testnet: false, usdcName: 'USD Coin',
    logUrls: [['https://base-rpc.publicnode.com', 45_000], ['https://gateway.tenderly.co/public/base', 10_000], ['https://base.public.blockpi.network/v1/rpc/public', 5_000]] },
  84532: { id: 84532, name: 'Base Sepolia', usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', explorer: 'https://sepolia.basescan.org', rpcUrl: 'https://sepolia.base.org', confirmations: 15, testnet: true, usdcName: 'USDC',
    logUrls: [['https://base-sepolia-rpc.publicnode.com', 45_000], ['https://base-sepolia.gateway.tenderly.co', 10_000]] },
  31337: { id: 31337, name: 'Local chain', usdc: (process.env.NEXT_PUBLIC_ROVIX_LOCAL_USDC as Address | undefined) ?? null, explorer: null, rpcUrl: 'http://127.0.0.1:8545', confirmations: 0, testnet: true, usdcName: 'USDC', logUrls: [] },
};

/**
 * The contracts this version of the site runs on. A site still configured with the ones they
 * replaced moves over by itself: the address is known in advance, and the server deploys to it.
 */
export const RELEASE = { chain: 8453, replaced: ['0xbD27c333ab5fa5509f7fA9a68C38c4E46ddb00C2', '0xa0a431Dc48886e923152C44f8adba3eB5de3a894'] as Address[], current: '0x5D313E57709266687825115a531aA379051CE622' as Address, admin: '0xBaCd5BCE1683BB6c0EF3771621f826f137c0487f' as Address, operator: '0x90c4761f5B05EE8D3563740fFe3d3e5FED5335dE' as Address };

export function networkFor(id: string | undefined): Network {
  const n = NETWORKS[Number(id || 8453)];
  if (!n) throw new Error(`Unsupported chain ${id}. Use 8453 (Base), 84532 (Base Sepolia) or 31337 (local).`);
  return n;
}

/**
 * Where idle USDC is lent: the Gauntlet USDC Prime vault on Morpho, read from Base on 27 December
 * 2026. It held $262 million, takes no fee, and needs seven days' notice for a riskier change.
 * RovixEarn stands between it and us, at an address known in advance like the other contracts.
 */
export const EARN = { chain: 8453, open: true, vault: '0xeE8F4eC5672F09119b96Ab6fB59C27E1b7e44b61' as Address, address: '0x2DEadc85ba4619051782ee4a78BD8c8e82770D83' as Address };

/**
 * Desks that trade real money. There is no cap on what one desk can be given. The admin can set
 * one on chain, which only ever limits money going in.
 */
export const TRADE = { chain: 8453, open: true, address: '0xc3Da1cDE0c1e70E487d94bB325e9Bb65d233df36' as Address, mostPerDesk: 2n ** 256n - 1n };

/** The ERC-8004 registries, at the addresses their authors publish. A local chain gets stand-ins. */
export const REGISTRIES: Record<number, { identity: Address; reputation: Address } | undefined> = {
  8453: { identity: '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432', reputation: '0x8004BAa17C55a88189AE136b182e5fdA19dE9b63' },
};

/**
 * Tokenized stocks issued by Coinbase on Base mainnet that Rovix can pay with. A stock is here
 * only if it has a Chainlink price feed listed by Coinbase and a deep USDC pool, both read from
 * the chain on 27 December 2026. Always matched by address: copies with the same ticker exist.
 */
export interface StockInfo { symbol: string; name: string; token: Address; pool: Address; feed: Address }
export const STOCKS: StockInfo[] = [
  { symbol: 'NVDAc', name: 'NVIDIA', token: '0xb20000000000000000000078ee7ce2fE4908108C', pool: '0xf668e21993f0acd7ab00bb1cfbaed0df28a3c8ec', feed: '0x04689a41629776563E6822F76f2e57D148d28513' },
  { symbol: 'TSLAc', name: 'Tesla', token: '0xb2000000000000000000001e800a7f5189430cD0', pool: '0x7a33000372f3f028f074182ccb9d16cbeefbf920', feed: '0xFaf869185383a24F8cb00e27BdA6b63B9905DCb4' },
  { symbol: 'GOOGLc', name: 'Alphabet', token: '0xb2000000000000000000002D0BA3164cc74f58B7', pool: '0x16c70f04c3080a127486cdf5a4c33c066bbf47c3', feed: '0x5bF49E0ffA937CE2FfF033c739aD7C634c4D34F2' },
  { symbol: 'AAPLc', name: 'Apple', token: '0xb200000000000000000000C2e324d24d7eEcd1fb', pool: '0xf5fcb9cdafce67d50afef298f88e709d2b946ba6', feed: '0x787f13dEa48Db0897CbCDD985de77809D837F988' },
  { symbol: 'AMZNc', name: 'Amazon', token: '0xb200000000000000000000d9192b6B456483C2E8', pool: '0x532e0f46d1e528507fc9454d5847c231f23bddf6', feed: '0x06A8E4b3aBB3B7543d8396FB2B763d22820cB295' },
  { symbol: 'METAc', name: 'Meta', token: '0xb2000000000000000000008bC8786B856E61707C', pool: '0xd072410fa13d242e1d53721bcf7af02e3455dc96', feed: '0x6526aE6797A76123638b863AeE4dD27Ba4E4b27D' },
  { symbol: 'MSFTc', name: 'Microsoft', token: '0xB200000000000000000000Ab99cFa739E253872B', pool: '0x2740c0faab738f6e346e545fde02aef9b1a01ee7', feed: '0xeB10A6c9aa7E537aEd766C08c35Dae35B321b18c' },
  { symbol: 'SPCXc', name: 'SpaceX', token: '0xb2000000000000000000007b9fcbd005511aCBd5', pool: '0x880db7dda4407d99508574e680d067d1164b3cfe', feed: '0x6A634B235903C4ad6376892180d6fF8612e3Fa68' },
  { symbol: 'ANTc', name: 'Anthropic', token: '0xb20000000000000000000016e38FD364d271Ba28', pool: '0x599c4225fe90214795a0be228d20d7680f8ced15', feed: '0xeEDc7412E991a3F2BD693eb2aC7fB0F27d4660dA' },
  { symbol: 'SNDKc', name: 'SanDisk', token: '0xb200000000000000000000397293Cb8cda9a10c5', pool: '0x2836e062a3fe75943a7f4a552e2365b98e414e75', feed: '0x388b0dC46C0Fb05A74BeE0994fa5b02c6Fcca2eA' },
  { symbol: 'MSTRc', name: 'Strategy', token: '0xb2000000000000000000004884b426556b92883d', pool: '0x66dcd42e6314b287110922ae36cb2a8bdeecc153', feed: '0xB3cE282CD188b35DA0E38D8Bc7d58e33173D202a' },
  { symbol: 'INTCc', name: 'Intel', token: '0xB2000000000000000000004AFF16039bA04bdFBc', pool: '0x3d384288fa79b51de882b06b617ab7989ccad4f3', feed: '0xAB657C39bac0D5886250D70849e2E3E008F2EECB' },
  { symbol: 'CRCLc', name: 'Circle', token: '0xB20000000000000000000019f6E7C675b73C2e4D', pool: '0x294666ad6a415e8c33af801225c04079bb4f1133', feed: '0x0231cF2635D1E17bB5c2462cc7504Ba1fBd61f33' },
];

/**
 * What can be paid with from a vault, read from the chain on 30 December 2026. Each has Coinbase's
 * own token, a Chainlink price feed on Base and more than $100,000 in its USDC pool. Where
 * Chainlink runs a feed around the clock, that is the one used. The list lives in RovixShares and
 * new ones are added there, after two days' notice.
 */
const ROUND_THE_CLOCK: Record<string, Address> = { NVDAc: '0x48D9731AF6cc55b879FE76a4Bd1A6c2C0bDaf944', TSLAc: '0xa5Ccd0315346b9A8A1D0AFEcD7Cc4e820e405e96', GOOGLc: '0xdD9b9EC942477AA672a15adF91AC5089BD86cD85' };
export const SHARE_STOCKS: StockInfo[] = [
  ...STOCKS.map((s) => ({ ...s, feed: ROUND_THE_CLOCK[s.symbol] ?? s.feed })),
  { symbol: 'AMDc', name: 'AMD', token: '0xB2000000000000000000000d8Ce462E99ee7A47B', pool: '0x138Cb591C4A7D854D796E1906af8228d84CB7642', feed: '0xCF5fc199F6Fd382c06268Eb68205C134E533baF1' },
  { symbol: 'NFLXc', name: 'Netflix', token: '0xb20000000000000000000058B8c947e44011dFE6', pool: '0x67Ba8dBeDC6D7f93f0F5967Aa2420715f1edC756', feed: '0x47B87f45bD4b579c39384BfDEc9B22aF43946E23' },
  { symbol: 'ORCLc', name: 'Oracle', token: '0xb200000000000000000000347AFbA223D7B6b63C', pool: '0x62B5452E80E50B047dcF6dd3Fb6a1D266C678eB5', feed: '0xA38eE6B67F266FdAcAcf7555226C792c75104687' },
  { symbol: 'PLTRc', name: 'Palantir', token: '0xb2000000000000000000007d16372840dF4dAbbe', pool: '0xA0473ceD0cd1bfB857e3E04B5FA4b6aF18C5e44d', feed: '0xe4A7ae370fbaed5B05F9bA1af56D2B5E10c8A0a5' },
];
/**
 * Paying with stocks: one contract beside the others, at an address known in advance. Version 2 is
 * built and tested but not live. It adds House Money, where agents spend only what a stock has
 * gained. To release it: set version to 2, put its address here, and move this one to `older`, where
 * people can still take their stocks from. Nothing of House Money is shown before that.
 */
export const SHARES = { chain: 8453, open: true, version: 1 as 1 | 2, address: '0xA99a950878a209283BfA1bc6bD75bbA61b6BfBc2' as Address, older: [] as Address[] };
/** Where version 2 would land, as it is built now. */
export const SHARES_NEXT = '0xBCBeCD7F30458D86c5682a71293F990BbE45F436' as Address;

/** Quadra, a launchpad on Base whose coins can be paired with these stocks. Its creators' fees can be sent to a vault. */
export const QUADRA = { chain: 8453, site: 'https://quadracomputer.xyz', factory: '0x006Da367654a487bb277fe25ff54f0fE0f741377' as Address, verdict: 'https://quadracomputer.xyz/api/skills/verdict' };
