'use client';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { formatEther, isAddress, parseEther, type Address } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { NETWORK, chainReader, explain, findWallets, signerFor, switchChain, type Provider, type WalletOption } from './wallet';
import { Addr, Busy, Copy, Field, Skeleton } from './ui';

/** Connects a new copy of the site to its own contracts, from any wallet, phone included. */
export function Setup() {
  const [health, setHealth] = useState<any>(), [wallets, setWallets] = useState<WalletOption[]>([]), [me, setMe] = useState<{ p: Provider; a: Address }>(), [protocol, setProtocol] = useState(''), [busy, setBusy] = useState<string | null>(null), [error, setError] = useState(''), [gas, setGas] = useState<bigint>(), [copied, setCopied] = useState(false);
  const key = useMemo(() => generatePrivateKey(), []), op = privateKeyToAccount(key).address, cron = useMemo(() => generatePrivateKey().slice(2, 50), []);
  useEffect(() => { fetch('/api/v1/health').then((r) => r.json()).then(setHealth).catch(() => setHealth({ missing: [], offline: true })); return findWallets(setWallets); }, []);
  // The server's key exists only in this tab until it is copied, so closing it by accident must not be silent.
  useEffect(() => { if (!protocol || copied) return; const f = (e: BeforeUnloadEvent) => e.preventDefault(); addEventListener('beforeunload', f); return () => removeEventListener('beforeunload', f); }, [protocol, copied]);
  const run = async (label: string, fn: () => Promise<void>) => { setBusy(label); setError(''); try { await fn(); } catch (e) { setError(explain(e)); } finally { setBusy(null); } };
  const wait = async (hash: `0x${string}`) => { const r = await chainReader().waitForTransactionReceipt({ hash }); if (r.status !== 'success') throw new Error('The network rejected the transaction.'); return r; };

  if (!health) return <div className="gatehouse"><Skeleton /></div>;
  if (health.protocol) return <div className="gatehouse"><h1 className="d d1">{health.ok ? 'This site is connected' : 'Almost there'}</h1>{health.missing?.length > 0 && <table className="rows"><tbody>{health.missing.map((m: any) => <tr key={m.name}><th scope="row" className="m">{m.name}</th><td>{m.what}</td></tr>)}</tbody></table>}{health.operator && !health.operator.allowed && <p className="err">The server&rsquo;s operator key is not approved on the contract. Its address is {health.operator.address}.</p>}{health.operator?.low && <p className="err">The operator address {health.operator.address} needs ETH on {NETWORK.name} for gas. It has {health.operator.gas}.</p>}<Link className="btn blue" href="/app">Open the console</Link></div>;

  const block = `NEXT_PUBLIC_ROVIX_CHAIN=${NETWORK.id}\nNEXT_PUBLIC_ROVIX_PROTOCOL=${protocol}\nROVIX_OPERATOR_KEY=${key}\nCRON_SECRET=${cron}`, noDb = health.missing.some((m: any) => m.name === 'DATABASE_URL');
  return (
    <div className="gatehouse" style={{ maxWidth: 820 }}>
      <h1 className="d d1">Set up this site</h1><p className="lede">Two transactions on {NETWORK.name}, then four settings to paste into your host. You need about 0.003 ETH on {NETWORK.name}. Keep this tab open until you have copied them.</p>
      {error && <p className="err" role="alert">{error}</p>}
      <section className="block" style={{ width: '100%', marginTop: 10 }}><h2 className="d d3">1. Connect the admin wallet</h2><p style={{ margin: '10px 0' }}>It can name operators, pause payments and lower the fee. It cannot touch customers&rsquo; money.</p>
        {me ? <p>Connected: <Addr value={me.a} /></p> : wallets.length ? <ul className="wallets">{wallets.map((w) => <li key={w.id}><button type="button" onClick={() => run('connect', async () => { const p = await w.open(), [a] = await p.request({ method: 'eth_requestAccounts' }); setMe({ p, a }); })}><span className="dot" />{w.name}</button></li>)}</ul> : <p>No wallet was found. On a phone, open this page inside your wallet app&rsquo;s browser.</p>}</section>
      <section className="block" style={{ width: '100%', marginTop: 10 }}><h2 className="d d3">2. Deploy the contracts</h2><p style={{ margin: '10px 0' }}>One transaction creates all of them. This browser also made a separate key for the server, which will submit payments.</p>
        {protocol ? <p>Deployed at <Addr value={protocol} /></p> : <button type="button" className="btn blue" disabled={!me || !!busy || !NETWORK.usdc} onClick={() => run('Confirm in your wallet', async () => { const [{ RovixProtocolAbi }, { RovixProtocolBytecode }] = await Promise.all([import('@contracts/abi'), import('@contracts/abi/bytecode')]); await switchChain(me!.p); const hash = await signerFor(me!.p, me!.a).deployContract({ abi: RovixProtocolAbi, bytecode: RovixProtocolBytecode, args: [NETWORK.usdc!, me!.a, op] }); setProtocol((await wait(hash)).contractAddress!); })}><Busy on={busy} busy="Confirm in your wallet">Deploy contracts</Busy></button>}
        {!protocol && <Field label="Already deployed them?" hint="Paste the protocol address. The operator key below will then need approving with setOperator.">{(p) => <input {...p} className="m" placeholder="0x..." onChange={(e) => isAddress(e.target.value) && setProtocol(e.target.value)} />}</Field>}</section>
      <section className="block" style={{ width: '100%', marginTop: 10 }}><h2 className="d d3">3. Give the server gas</h2><p style={{ margin: '10px 0' }}>The server pays the network fee for each settlement from <Addr value={op} />. 0.002 ETH covers roughly a thousand payments at usual Base prices. Come back to this page any time to see if it is running low.</p>
        {gas !== undefined && gas > 0n ? <p>It has {formatEther(gas)} ETH.</p> : <button type="button" className="btn blue" disabled={!me || !protocol || !!busy} onClick={() => run('Confirm in your wallet', async () => { await switchChain(me!.p); await wait(await signerFor(me!.p, me!.a).sendTransaction({ to: op, value: parseEther('0.002') })); setGas(await chainReader().getBalance({ address: op })); })}><Busy on={busy} busy="Confirm in your wallet">Send 0.002 ETH</Busy></button>}</section>
      <section className="block" style={{ width: '100%', marginTop: 10 }}><h2 className="d d3">4. Paste these into your host</h2><p style={{ margin: '10px 0' }}>On Vercel: Settings, then Environment Variables. The operator key and secret are private and will not be shown again. Then redeploy.</p>{noDb && <p style={{ margin: '10px 0' }}>This site has no database yet. Add one in Vercel under Storage, which sets DATABASE_URL for you.</p>}
        {protocol ? <><pre className="code" tabIndex={0} aria-label="Environment variables">{block}</pre><div className="row" style={{ marginTop: 12 }} onClick={() => setCopied(true)}><Copy text={block} label="Copy all" /></div></> : <p className="hint">They appear here after step 2.</p>}</section>
    </div>
  );
}
