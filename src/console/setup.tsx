'use client';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { createWalletClient, formatEther, getAddress, getContractAddress, http, isAddress, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { CHAIN, chainReader, explain } from './signing';
import { STOCKS } from '@/lib/network';
import { NETWORK } from './wallet';
import { Busy, Copy, Field, Skeleton } from './ui';

const live = async (a: Address) => ((await chainReader().getCode({ address: a })) ?? '0x').length > 2;

/**
 * Connects a new copy of the site to its own contracts, with no wallet connected here.
 *
 * The page makes the server's key. The owner saves it, sends that address a little ETH from
 * anywhere, and the key deploys the contracts itself, naming the owner's wallet as admin. What
 * is left of the ETH pays for settlements. A first deployment lands at an address that can be
 * worked out beforehand, so every setting can be saved before any money moves.
 */
export function Setup() {
  const [health, setHealth] = useState<any>(), [admin, setAdmin] = useState(''), [pasted, setPasted] = useState(''), [saved, setSaved] = useState(false), [gas, setGas] = useState(0n), [done, setDone] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const fresh = useMemo(() => generatePrivateKey(), []), cron = useMemo(() => generatePrivateKey().slice(2, 50), []);
  const old = pasted.match(/0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/)?.[0] as Hex | undefined, key = old ?? fresh, server = useMemo(() => privateKeyToAccount(key), [key]), protocol = getContractAddress({ from: server.address, nonce: 0n });

  useEffect(() => { void (async () => {
    const h = await fetch('/api/v1/health').then((r) => r.json()).catch(() => ({ missing: [], offline: true }));
    // The settings may have been saved before the contracts were deployed. Then carry on from there.
    if (h.protocol && !h.contracts) h.waiting = !(await live(h.protocol).catch(() => true));
    setHealth(h);
  })(); }, []);
  const ready = saved || !!old;
  useEffect(() => {
    if (!ready || done) return;
    let on = true; setGas(0n);
    const look = async () => { try { const [g, d] = await Promise.all([chainReader().getBalance({ address: server.address }), live(protocol)]); if (on) { setGas(g); if (d) setDone(true); } } catch { /* asked again shortly */ } };
    void look(); const t = setInterval(look, 3000); return () => { on = false; clearInterval(t); };
  }, [ready, done, server, protocol]);

  const deploy = async () => {
    setBusy(true); setError('');
    try {
      const [{ RovixProtocolAbi }, { RovixProtocolBytecode }] = await Promise.all([import('@contracts/abi'), import('@contracts/abi/bytecode')]), pub = chainReader();
      if (await pub.getTransactionCount({ address: server.address }) !== 0) throw new Error('This server key has been used before. Reload this page to start with a new one.');
      // Base needs only a token tip. Leaving the fee to defaults could ask for more ETH than the page did.
      const { baseFeePerGas } = await pub.getBlock(), tip = 1_000_000n, fees = { maxPriorityFeePerGas: tip, maxFeePerGas: (baseFeePerGas ?? 0n) * 2n + tip };
      const tx = { abi: RovixProtocolAbi, bytecode: RovixProtocolBytecode, args: [NETWORK.usdc!, admin.trim() as Address, server.address, NETWORK.id === 8453 ? STOCKS.map(({ token, pool, feed }) => ({ token, pool: getAddress(pool), feed })) : []] } as const;
      const hash = await createWalletClient({ account: server, chain: CHAIN, transport: http(CHAIN.rpcUrls.default.http[0]) }).deployContract({ ...tx, ...fees, nonce: 0 });
      if ((await pub.waitForTransactionReceipt({ hash })).status !== 'success') throw new Error('The network rejected the transaction.');
      setDone(true);
    } catch (e) { const m = e instanceof Error ? e.message : ''; setError(/insufficient funds|exceeds the balance|exceeds allowance|out of gas/i.test(m) ? 'That is not quite enough ETH. Send a little more to the same address.' : explain(e)); }
    finally { setBusy(false); }
  };

  if (!health) return <div className="gatehouse"><Skeleton /></div>;
  if (health.protocol && !health.waiting) return <div className="gatehouse"><h1 className="d d1">{health.ok ? 'This site is connected' : 'Almost there'}</h1>{health.missing?.length > 0 && <table className="rows"><tbody>{health.missing.map((m: any) => <tr key={m.name}><th scope="row" className="m">{m.name}</th><td>{m.what}</td></tr>)}</tbody></table>}{health.events === false && <p className="err">This site cannot read events from {NETWORK.name} right now. Add your own connection in Vercel as ROVIX_RPC_URL.</p>}{(health.connection === 'not answering' || health.connection === 'wrong network') && <p className="err">{health.connection === 'wrong network' ? `ROVIX_RPC_URL is for another network. It has to be for ${NETWORK.name}.` : 'ROVIX_RPC_URL is not answering, so shared connections are being used. Check that you copied all of it.'}</p>}{health.chainError && <p className="err">{health.chainError} Try again in a minute.</p>}{health.operator && !health.operator.allowed && <p className="err">The server&rsquo;s operator key is not approved on the contract. Its address is {health.operator.address}.</p>}{health.operator?.low && <p className="err">The operator address {health.operator.address} needs ETH on {NETWORK.name} for gas. It has {health.operator.gas}.</p>}<Link className="btn blue" href="/app">Open the console</Link></div>;

  const to = admin.trim(), good = isAddress(to), noDb = health.missing?.some((m: any) => m.name === 'DATABASE_URL');
  const block = `NEXT_PUBLIC_ROVIX_CHAIN=${NETWORK.id}\nNEXT_PUBLIC_ROVIX_PROTOCOL=${protocol}\nROVIX_OPERATOR_KEY=${key}\nCRON_SECRET=${cron}`;
  return (
    <div className="gatehouse setup">
      <h1 className="d d1">Set up this site</h1><p className="lede">Four steps. You do not need to connect a wallet.</p>
      <section className="block"><h2 className="d d3">1. Your wallet address</h2>
        <Field label="This wallet will be the admin" hint="From any wallet app you control, on a phone or computer. Not an exchange address." error={to && !good ? 'That is not an address.' : undefined}>{(p) => <input {...p} className="m" placeholder="0x..." autoComplete="off" spellCheck={false} value={admin} disabled={busy || done} onChange={(e) => setAdmin(e.target.value)} />}</Field></section>
      {good && !old && <section className="block"><h2 className="d d3">2. Save these settings</h2>
        <p>Copy them into Vercel, under Settings, then Environment Variables. Keep a second copy somewhere private. They are shown only once.</p>
        {noDb && <p>This site has no database yet. Add one in Vercel under Storage, which sets DATABASE_URL for you.</p>}
        <pre className="code" tabIndex={0} aria-label="Environment variables">{block}</pre><div className="row"><Copy text={block} label="Copy all" /></div>
        <label className="check"><input type="checkbox" checked={saved} disabled={busy || done} onChange={(e) => setSaved(e.target.checked)} /><span>I have saved them</span></label></section>}
      {good && ready && <section className="block"><h2 className="d d3">3. Send 0.003 ETH</h2>
        {done ? <p>Done.</p> : <><p>Send it on the <b>{NETWORK.name}</b> network, from any wallet or exchange. It pays to switch the site on, then covers network fees.</p>
          <div className="row"><code className="m addr">{server.address}</code><Copy text={server.address} label="Copy address" /></div>
          <p role="status">{gas > 0n ? `${formatEther(gas)} ETH has arrived.` : 'Waiting for it to arrive. This page checks by itself.'}</p>
          {gas > 0n && <p>Your admin wallet will be <span className="m addr-in">{to}</span>. Make sure it is right. Only that wallet can change it later.</p>}
          {error && <p className="err" role="alert">{error}</p>}
          <button type="button" className="btn blue" disabled={gas === 0n || busy || !NETWORK.usdc} onClick={deploy}><Busy on={busy ? 'deploy' : null} busy="Switching on">Switch it on</Busy></button></>}</section>}
      {done && <section className="block"><h2 className="d d3">4. Redeploy</h2><p>The contracts are live. In Vercel, open Deployments and press Redeploy. Then reload this page.</p></section>}
      {!done && !saved && <details className="fold"><summary>I already started</summary><div><Field label="Paste the settings you saved" hint="They stay in this browser." error={pasted && !old ? 'The server key is not in there.' : undefined}>{(p) => <textarea {...p} className="m" rows={4} autoComplete="off" spellCheck={false} value={pasted} onChange={(e) => setPasted(e.target.value)} />}</Field></div></details>}
    </div>
  );
}
