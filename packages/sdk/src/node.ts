import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { Rovix, RovixError } from './client';
import { linkCode } from './protocol';

declare const ROVIX_DEFAULT_URL: string | undefined;
/** The site this package was downloaded from. */
export const DEFAULT_URL = typeof ROVIX_DEFAULT_URL === 'string' ? ROVIX_DEFAULT_URL : '';

export interface ConnectOptions {
  /** Your Rovix site. Left out, it is the one this package came from. */
  apiUrl?: string;
  /** What the owner sees. Use a different name for each agent on this machine. */
  name?: string;
  /** Where to keep the agent's key. By default, a private file in your home folder. */
  file?: string;
  /** Keep waiting until the owner approves. With false, throws `not_connected` with the link. */
  wait?: boolean;
  /** Called with the link to show the owner. By default it is printed. */
  onLink?: (link: string, code: string) => void;
  fetch?: typeof fetch;
}
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'agent';

/**
 * Connect this agent to its owner's account. The first time, it makes its own key, keeps it
 * in a file only this user can read, and gives a link for the owner to approve. After that
 * it connects by itself. The key never leaves this machine and nobody has to copy it.
 */
export async function connect(o: ConnectOptions = {}): Promise<Rovix> {
  const env = process.env;
  if (env.ROVIX_AGENT_KEY && env.ROVIX_ACCOUNT && env.ROVIX_AGENT_ID) return Rovix.fromEnv({ ...env, ROVIX_API_URL: env.ROVIX_API_URL || o.apiUrl || DEFAULT_URL });
  const apiUrl = (o.apiUrl || env.ROVIX_API_URL || DEFAULT_URL).replace(/\/+$/, ''), name = o.name || env.ROVIX_AGENT_NAME || 'My agent';
  if (!apiUrl) throw new RovixError('missing_env', 'Set ROVIX_API_URL to the address of your Rovix site.');
  const file = o.file ?? join(homedir(), '.rovix', `${new URL(apiUrl).host.replace(/[^a-z0-9.-]/gi, '_')}-${slug(name)}.json`);
  let kept: { privateKey?: `0x${string}`; account?: string; agentId?: string } = {};
  try { kept = JSON.parse(readFileSync(file, 'utf8')); } catch { /* the first run */ }
  if (!kept.privateKey) { kept = { privateKey: generatePrivateKey() }; save(file, kept); }
  const key = kept.privateKey!;
  if (kept.account && kept.agentId) return new Rovix({ account: kept.account, agentId: kept.agentId, privateKey: key, apiUrl, fetch: o.fetch });

  const address = privateKeyToAccount(key).address, code = linkCode(address), link = `${apiUrl}/app/agents?connect=${address}&name=${encodeURIComponent(name.slice(0, 40))}`;
  for (let shown = false, until = Date.now() + 30 * 60_000; ; ) {
    const found = await Rovix.find(apiUrl, key, o.fetch);
    if (found) { save(file, { privateKey: key, account: found.account, agentId: found.agentId }); return found; }
    if (o.wait === false || Date.now() > until) throw new RovixError('not_connected', `Not connected yet. Ask the owner to open this link and approve it: ${link}\nIt should show the code ${code}.`, 0, { link, code });
    if (!shown) { shown = true; (o.onLink ?? ((l, c) => console.error(`\nTo connect this agent, open:\n${l}\n\nCheck that it shows the code ${c}. Waiting for approval...\n`)))(link, code); }
    await new Promise((ok) => setTimeout(ok, 3000));
  }
}

function save(file: string, v: object) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(v, null, 2), { mode: 0o600 }); chmodSync(file, 0o600);
}
