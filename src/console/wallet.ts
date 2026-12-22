import { networkFor } from '@/lib/network';

/** Finding wallets. Everything that signs or reads the chain is in signing.ts, which the console loads after it has appeared. */
export interface Provider { request(a: { method: string; params?: unknown }): Promise<any>; on?(e: string, f: (...a: any[]) => void): void; removeListener?(e: string, f: (...a: any[]) => void): void; disconnect?(): Promise<void> }
export interface WalletOption { id: string; name: string; hint?: string; icon?: string; /** Quietly: come back to a wallet already approved, and never ask for anything. */
  open(quiet?: boolean): Promise<Provider>; warm?(): Promise<unknown> }

export const NETWORK = networkFor(process.env.NEXT_PUBLIC_ROVIX_CHAIN);
let link: Promise<any> | undefined, passkey: Provider | undefined;
const projectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID;

export function findWallets(update: (w: WalletOption[]) => void): () => void {
  const found = new Map<string, WalletOption>();
  const others: WalletOption[] = [];
  if (projectId && NETWORK.id !== 31337) others.push({ id: 'walletconnect', name: 'WalletConnect', hint: 'Any phone wallet', warm: () => import('@walletconnect/ethereum-provider'), open: async (quiet) => {
    const p = await (link ??= (async () => {
      const { EthereumProvider } = await import('@walletconnect/ethereum-provider');
      return EthereumProvider.init({ projectId, logger: 'silent', optionalChains: [NETWORK.id], showQrModal: true, qrModalOptions: { themeMode: 'light', themeVariables: { '--wcm-accent-color': '#0052ff', '--wcm-container-border-radius': '0px', '--wcm-font-family': getComputedStyle(document.body).fontFamily } }, metadata: { name: 'Rovix', description: 'Spending accounts for AI agents', url: location.origin, icons: [`${location.origin}/logo.png`] } });
    })().catch((e) => { link = undefined; throw e; }));
    if (!p.session) { if (quiet) throw new Error('No wallet to come back to.'); const soon = p.connect(); void frameWindow(); await soon; }
    return p as unknown as Provider;
  } });
  if (NETWORK.id !== 31337) others.push({ id: 'base', name: 'Base Account', hint: 'No app needed. Use a passkey', warm: () => import('@base-org/account'), open: async () => {
    const { createBaseAccountSDK } = await import('@base-org/account');
    return (passkey ??= createBaseAccountSDK({ appName: 'Rovix', appLogoUrl: `${location.origin}/logo.png`, appChainIds: [NETWORK.id] }).getProvider() as unknown as Provider);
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
