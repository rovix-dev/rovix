import { createPublicClient, createWalletClient, custom, defineChain, http, BaseError, ContractFunctionRevertedError, UserRejectedRequestError, type Address, type Hex, type PublicClient } from 'viem';
import { base, baseSepolia } from 'viem/chains';
import { NETWORK, type Provider } from './wallet';

const localRpc = process.env.NEXT_PUBLIC_ROVIX_LOCAL_RPC || NETWORK.rpcUrl;
export const CHAIN = NETWORK.id === 8453 ? base : NETWORK.id === 84532 ? baseSepolia
  : defineChain({ id: NETWORK.id, name: NETWORK.name, nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [localRpc] } } });
let reader: PublicClient | undefined;
export const chainReader = () => (reader ??= createPublicClient({ chain: CHAIN, transport: http(NETWORK.id === 31337 ? localRpc : undefined), pollingInterval: NETWORK.id === 31337 ? 200 : 1500 }) as PublicClient);

export async function switchChain(p: Provider) {
  const want = `0x${NETWORK.id.toString(16)}`;
  if (Number(await p.request({ method: 'eth_chainId' })) === NETWORK.id) return;
  try { await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: want }] }); }
  catch (e: any) {
    if (e?.code !== 4902 && e?.data?.originalError?.code !== 4902 && !/unrecognized|not been added|unknown chain/i.test(e?.message ?? '')) throw e;
    await p.request({ method: 'wallet_addEthereumChain', params: [{ chainId: want, chainName: CHAIN.name, nativeCurrency: CHAIN.nativeCurrency, rpcUrls: CHAIN.rpcUrls.default.http, blockExplorerUrls: NETWORK.explorer ? [NETWORK.explorer] : undefined }] });
  }
}
export const signerFor = (p: Provider, account: Address) => createWalletClient({ account, chain: CHAIN, transport: custom(p as any) });

/** Checked first, then sent, so a transaction that would fail is explained before it costs anything. */
export async function sendTx(p: Provider, account: Address, { patient, ...tx }: { address: Address; abi: any; functionName: string; args?: readonly unknown[]; patient?: boolean }): Promise<Hex> {
  await switchChain(p);
  // Just after money arrives, a node can still be a block or two behind.
  for (let i = 0; ; i++) {
    try { await chainReader().simulateContract({ account, ...tx } as any); break; }
    catch (e) { if (!patient || i === 6 || !/NotEnoughUnallocated|allowance|returned no data|NotAVault/i.test(String((e as Error)?.message))) throw e; await new Promise((r) => setTimeout(r, 900)); }
  }
  return signerFor(p, account).writeContract(tx as any);
}

const WORDS: Record<string, string> = {
  FailedDeployment: 'Your vault is already open. Reload the page and try again.', TransferFailed: 'That address would not take it.', NotAllowed: 'This cannot be done from a vault.', BadListing: 'This stock and its pool do not match, or it is already listed.',
  NotOwner: 'Only the wallet that owns this account can do that. Switch wallets and try again.', NotEnoughUnallocated: 'There is not enough free money in the account. Add USDC, or lower another agent\u2019s share.', NotEnoughCredits: 'There are not enough free credits for that.',
  SignerInUse: 'That key was already used by an agent in this account. Use a new one.', AgentIsDisabled: 'This agent is closed for good.', ReleaseNotReady: 'These credits are still in their 24-hour notice period.', NothingToRelease: 'There are no credits waiting to come back.', OverAllocation: 'That is more than the agent has.', ZeroAddress: 'Enter a real address.', ZeroAmount: 'Enter an amount above zero.', OverDeskLimit: 'That is more than one desk may hold right now.', TooLittle: 'Start with at least $1.', TradingPaused: 'Trading is paused right now. Your money can still be taken out.', PriceTooFar: 'The pool\u2019s price is too far from the market\u2019s right now. Try again shortly.', StalePrice: 'There is no recent price for this, so it cannot be sold right now. You can take it out unsold.', BadLimits: 'Those limits do not fit together.', NotEnough: 'The desk does not have that much.', MoreThanYouHave: 'That is more than you have there.', NonceAlreadyUsed: 'That payment already settled.', NotReady: 'That key cannot start yet. It has to wait two days from when it was announced.', NotAdmin: 'Only the wallet that runs Rovix can do that.', OwnableUnauthorizedAccount: 'Only the wallet that runs Rovix can do that.', NotEnoughUnsplit: 'There is not that much to take out.',
};
export function explain(e: unknown): string {
  if (e instanceof BaseError) {
    if (e.walk((x) => x instanceof UserRejectedRequestError)) return 'You declined it in your wallet. Nothing changed.';
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    if (r?.data?.errorName) return WORDS[r.data.errorName] ?? `The contract refused this (${r.data.errorName}).`;
    if (/insufficient funds/i.test(e.message)) return `Your wallet needs a little ETH on ${NETWORK.name} to pay for gas.`;
    if (/exceeds balance/i.test(e.message)) return 'Your wallet does not have that much.';
    return `The network did not accept this: ${e.shortMessage}`;
  }
  const x = e as any;
  if (x?.code === 4001 || /reject|denied|cancel|closed|request reset/i.test(x?.message ?? '')) return 'You declined it in your wallet. Nothing changed.';
  return x?.message || 'Something went wrong. Try again.';
}
