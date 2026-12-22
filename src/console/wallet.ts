import { createPublicClient, createWalletClient, custom, defineChain, http, BaseError, ContractFunctionRevertedError, UserRejectedRequestError, type Address, type Hex, type PublicClient } from 'viem';
import { base, baseSepolia } from 'viem/chains';
import { networkFor } from '@/lib/network';

/** Wallet access, with nothing loaded until someone picks a wallet. */
export interface Provider { request(a: { method: string; params?: unknown }): Promise<any>; on?(e: string, f: (...a: any[]) => void): void; removeListener?(e: string, f: (...a: any[]) => void): void; disconnect?(): Promise<void> }
export interface WalletOption { id: string; name: string; hint?: string; icon?: string; open(): Promise<Provider>; warm?(): Promise<unknown> }

export const NETWORK = networkFor(process.env.NEXT_PUBLIC_ROVIX_CHAIN);
const localRpc = process.env.NEXT_PUBLIC_ROVIX_LOCAL_RPC || NETWORK.rpcUrl;
export const CHAIN = NETWORK.id === 8453 ? base : NETWORK.id === 84532 ? baseSepolia
  : defineChain({ id: NETWORK.id, name: NETWORK.name, nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [localRpc] } } });
let reader: PublicClient | undefined;
export const chainReader = () => (reader ??= createPublicClient({ chain: CHAIN, transport: http(NETWORK.id === 31337 ? localRpc : undefined), pollingInterval: NETWORK.id === 31337 ? 200 : 1500 }) as PublicClient);

const projectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID;

export function findWallets(update: (w: WalletOption[]) => void): () => void {
  const found = new Map<string, WalletOption>();
  const others: WalletOption[] = [];
  if (projectId && NETWORK.id !== 31337) others.push({ id: 'walletconnect', name: 'WalletConnect', hint: 'Any phone wallet', warm: () => import('@walletconnect/ethereum-provider'), open: async () => {
    const { EthereumProvider } = await import('@walletconnect/ethereum-provider');
    const p = await EthereumProvider.init({ projectId, logger: 'silent', optionalChains: [NETWORK.id], showQrModal: true, qrModalOptions: { themeMode: 'light', themeVariables: { '--wcm-accent-color': '#0052ff', '--wcm-container-border-radius': '0px', '--wcm-font-family': getComputedStyle(document.body).fontFamily } }, metadata: { name: 'Rovix', description: 'Spending accounts for AI agents', url: location.origin, icons: [`${location.origin}/logo.png`] } });
    const soon = p.connect(); void frameWindow(); await soon; return p as unknown as Provider;
  } });
  if (NETWORK.id !== 31337) others.push({ id: 'base', name: 'Base Account', hint: 'No app needed. Use a passkey', warm: () => import('@base-org/account'), open: async () => {
    const { createBaseAccountSDK } = await import('@base-org/account');
    return createBaseAccountSDK({ appName: 'Rovix', appLogoUrl: `${location.origin}/logo.png`, appChainIds: [NETWORK.id] }).getProvider() as unknown as Provider;
  } });
  const publish = () => {
    const list = [...found.values()], legacy = (window as any).ethereum as Provider | undefined;
    if (!list.length && legacy) list.push({ id: 'injected', name: 'Wallet in this browser', hint: 'Ready to use', open: async () => legacy });
    update([...list, ...others]);
  };
  const seen = (e: any) => { const { info, provider } = e.detail; found.set(info.rdns ?? info.uuid, { id: info.rdns ?? info.uuid, name: info.name, hint: 'In this browser', icon: typeof info.icon === 'string' && info.icon.startsWith('data:image/') ? info.icon : undefined, open: async () => provider }); publish(); };
  window.addEventListener('eip6963:announceProvider', seen); window.dispatchEvent(new Event('eip6963:requestProvider')); publish();
  return () => window.removeEventListener('eip6963:announceProvider', seen);
}

/** The WalletConnect window lives in its own shadow tree. Page styles set its colours; the frame has to be added inside. */
async function frameWindow() {
  for (let i = 0; i < 40; i++) {
    const root = document.querySelector('w3m-modal')?.shadowRoot;
    if (root) {
      const css = new CSSStyleSheet(); css.replaceSync('wui-card { box-shadow: none !important; } wui-card::before { box-shadow: inset 0 0 0 3px #0d0f13 !important; } @media (max-width: 430px) { wui-card::before { box-shadow: inset 0 3px 0 #0d0f13 !important; } }');
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, css]; return;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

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
export async function sendTx(p: Provider, account: Address, tx: { address: Address; abi: any; functionName: string; args?: readonly unknown[] }): Promise<Hex> {
  await switchChain(p);
  await chainReader().simulateContract({ account, ...tx } as any);
  return signerFor(p, account).writeContract(tx as any);
}

const WORDS: Record<string, string> = {
  NotOwner: 'Only the wallet that owns this account can do that. Switch wallets and try again.', NotEnoughUnallocated: 'There is not enough free money in the account. Add USDC, or lower another agent\u2019s share.', NotEnoughCredits: 'There are not enough free credits for that.',
  SignerInUse: 'That key was already used by an agent in this account. Use a new one.', AgentIsDisabled: 'This agent is closed for good.', ReleaseNotReady: 'These credits are still in their 24-hour notice period.', NothingToRelease: 'There are no credits waiting to come back.', OverAllocation: 'That is more than the agent has.', ZeroAddress: 'Enter a real address.', ZeroAmount: 'Enter an amount above zero.', NonceAlreadyUsed: 'That payment already settled.',
};
export function explain(e: unknown): string {
  if (e instanceof BaseError) {
    if (e.walk((x) => x instanceof UserRejectedRequestError)) return 'You declined it in your wallet. Nothing changed.';
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    if (r?.data?.errorName) return WORDS[r.data.errorName] ?? `The contract refused this (${r.data.errorName}).`;
    if (/insufficient funds/i.test(e.message)) return `Your wallet needs a little ETH on ${NETWORK.name} to pay for gas.`;
    if (/exceeds balance/i.test(e.message)) return 'Your wallet does not have that much USDC.';
    return `The network did not accept this: ${e.shortMessage}`;
  }
  const x = e as any;
  if (x?.code === 4001 || /reject|denied|cancel|closed|request reset/i.test(x?.message ?? '')) return 'You declined it in your wallet. Nothing changed.';
  return x?.message || 'Something went wrong. Try again.';
}
