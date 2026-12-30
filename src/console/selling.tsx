'use client';
import Link from 'next/link';
import { useState } from 'react';
import { formatUsd, parseUsd } from '@/lib/money';
import { CATEGORIES, CATEGORY_NAMES } from '@/lib/policy';
import { ApiKeys } from './api-keys';
import { call, useAction, useLoad, useRovix } from './state';
import { Addr, Busy, Copy, Dialog, Empty, Field, Money, Skeleton, Tag, short, usd, when } from './ui';

export function Selling() {
  const { me } = useRovix(), { data, error, reload } = useLoad<any>(me?.provider ? '/provider' : null), [open, setOpen] = useState<any>(null), { busy, run } = useAction();
  if (!me?.provider) return <><div className="head"><h1 className="d d2">Selling</h1></div><Empty title="Charge agents for your service"><p>Add your address, set a price and connect your API. <Link href="/docs/providers">Read how it works</Link></p><button type="button" className="btn blue" onClick={() => setOpen('profile')}>Start selling</button></Empty>{open && <Profile onClose={() => setOpen(null)} />}</>;
  if (error && !data) return <p className="err" role="alert">{error}</p>;
  if (!data) return <><div className="head"><h1 className="d d2">Selling</h1></div><Skeleton rows={6} /></>;
  const { totals: t, services, payments, provider } = data;
  return (
    <>
      <div className="head"><h1 className="d d2">Selling</h1><button type="button" className="btn small quiet" onClick={() => setOpen('profile')}>Edit profile</button></div>
      <p className="lede">{provider.name}, paid to <Addr value={provider.payout} /></p>
      <dl className="reads"><div><dt>Earned</dt><dd>{usd(t.earned)}</dd></div><div><dt>Ready to collect</dt><dd>{usd(t.waiting)}</dd></div><div><dt>Refunded</dt><dd>{usd(t.refunded)}</dd></div><div><dt>Payments</dt><dd>{t.payments}</dd></div></dl>
      {t.waiting !== '0' && <div className="row" style={{ marginTop: 24 }}><button type="button" className="btn blue" disabled={!!busy} onClick={() => run('Collecting', async () => { const r = await call('POST', '/provider/collect', {}); reload(); if (r.waiting !== '0') throw new Error('Part of it could not be collected yet. Try again in a minute.'); }, 'Collected to your payout address')}><Busy on={busy} busy="Collecting">Collect {usd(t.waiting)} now</Busy></button></div>}
      <section className="block" aria-labelledby="svc"><div className="head"><h2 id="svc" className="d d3">Services</h2><button type="button" className="btn small blue" onClick={() => setOpen({})}>Add a service</button></div>
        {!services.length ? <p className="lede">Add a service to get an ID for your code.</p> : <div className="scroll" tabIndex={0}><table className="rows acts"><tbody>{services.map((s: any) => <tr key={s.id}><th scope="row">{s.name}{!s.active && <span className="hint"> (closed)</span>}</th><td>{usd(s.unitPrice)} {s.pricing === 'metered' ? `for each ${s.unit}` : 'a call'}, {CATEGORY_NAMES[s.category as keyof typeof CATEGORY_NAMES]}</td><td><div className="row"><Copy text={s.id} label="Copy ID" /><button type="button" className="btn small quiet" onClick={() => setOpen(s)}>Edit</button></div></td></tr>)}</tbody></table></div>}</section>
      {services.length > 0 && <ApiKeys heading="Key for your server" />}
      <section className="block" aria-labelledby="inc"><h2 id="inc" className="d d3" style={{ marginBottom: 12 }}>Payments received</h2>
        {!payments.length ? <p className="lede">None yet.</p> : <div className="scroll" tabIndex={0}><table className="rows hist"><tbody>{payments.map((p: any) => <tr key={p.id}><th scope="row">{p.serviceName ?? 'Direct payment'}</th><td><Tag s={p.status === 'accepted' ? 'accepted' : p.status} /></td><td className="m">{when(p.createdAt)}</td><td>{p.rail === 'credits' && p.status === 'accepted' && <button type="button" className="link" onClick={() => setOpen({ refund: p })}>Refund</button>}</td><td className="num">{usd(p.amount)}</td></tr>)}</tbody></table></div>}</section>
      {open === 'profile' ? <Profile onClose={() => setOpen(null)} /> : open?.refund ? <Refund p={open.refund} done={reload} onClose={() => setOpen(null)} /> : open && <Service s={open.id ? open : null} done={reload} onClose={() => setOpen(null)} />}
    </>
  );
}

function Profile({ onClose }: { onClose(): void }) {
  const { me, refresh } = useRovix(), { busy, error, run } = useAction(), p = me?.provider, [name, setName] = useState(p?.name ?? ''), [web, setWeb] = useState(p?.website ?? ''), [pay, setPay] = useState<string>(p?.payout ?? me?.wallet ?? ''), account = me?.account?.address;
  return <Dialog title="Your seller profile" onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run('Saving', async () => { await call('PUT', '/provider', { name, website: web, payout: pay }); await refresh(); }, 'Profile saved')) onClose(); }}>
    <Field label="Name" hint="Customers see this.">{(x) => <input {...x} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />}</Field><Field label="Website" hint="Optional.">{(x) => <input {...x} type="url" value={web} onChange={(e) => setWeb(e.target.value)} placeholder="https://" />}</Field>
    <Field label="Pay me at" hint="This address is public. To use another wallet, sign in with it.">{(x) => <select {...x} value={pay} onChange={(e) => setPay(e.target.value)}>{me && <option value={me.wallet}>My wallet, {short(me.wallet)}</option>}{account && <option value={account}>My Rovix account, {short(account)}</option>}</select>}</Field>{error && <p className="err" role="alert">{error}</p>}
    <div className="row end-row"><button className="btn blue" disabled={!!busy || !name.trim()}><Busy on={busy} busy="Saving">Save profile</Busy></button></div></form></Dialog>;
}
function Service({ s, done, onClose }: { s: any; done(): void; onClose(): void }) {
  const { busy, error, run } = useAction(), { health } = useRovix(), [f, setF] = useState({ name: s?.name ?? '', description: s?.description ?? '', category: s?.category ?? 'apis', url: s?.url ?? '', pricing: s?.pricing ?? 'fixed', price: s ? formatUsd(s.unitPrice, { symbol: false }).replace(/,/g, '') : '', unit: s?.unit ?? 'request', acceptsCredits: s?.acceptsCredits ?? true, stocks: (s?.stocks ?? []) as string[], listed: s?.listed ?? true, active: s?.active ?? true }), up = (p: Partial<typeof f>) => setF({ ...f, ...p }), n = parseUsd(f.price);
  return <Dialog title={s ? 'Edit service' : 'Add a service'} onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); const { price, ...rest } = f; void price; if (await run('Saving', async () => { await call(s ? 'PUT' : 'POST', `/provider/services${s ? `/${s.id}` : ''}`, { ...rest, unitPrice: n!.toString(), unit: f.pricing === 'fixed' ? 'request' : f.unit }); done(); }, 'Service saved')) onClose(); }}>
    <Field label="Name">{(x) => <input {...x} maxLength={60} value={f.name} onChange={(e) => up({ name: e.target.value })} />}</Field><Field label="What it does">{(x) => <textarea {...x} rows={2} maxLength={280} value={f.description} onChange={(e) => up({ description: e.target.value })} />}</Field>
    <Field label="Type" hint="Some agents can only buy certain types.">{(x) => <select {...x} value={f.category} onChange={(e) => up({ category: e.target.value })}>{CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_NAMES[c]}</option>)}</select>}</Field>
    <Field label="Pricing">{(x) => <select {...x} value={f.pricing} onChange={(e) => up({ pricing: e.target.value })}><option value="fixed">Same price every call</option><option value="metered">Price per unit used</option></select>}</Field>
    {f.pricing === 'metered' && <Field label="Unit" hint="Such as token, second or page.">{(x) => <input {...x} maxLength={24} value={f.unit} onChange={(e) => up({ unit: e.target.value })} />}</Field>}
    <Money label={f.pricing === 'metered' ? `Price for each ${f.unit || 'unit'}` : 'Price'} value={f.price} set={(price) => up({ price })} hint="As small as $0.000001. The buyer pays the fee." />
    <Field label="Web address" hint="Optional.">{(x) => <input {...x} type="url" value={f.url} onChange={(e) => up({ url: e.target.value })} placeholder="https://" />}</Field>
    <label className="check"><input type="checkbox" checked={f.acceptsCredits} onChange={(e) => up({ acceptsCredits: e.target.checked })} /><span>Accept credits</span></label>{health.stocks && <label className="check"><input type="checkbox" checked={f.stocks.length > 0} onChange={(e) => up({ stocks: e.target.checked ? ['*'] : [] })} /><span>Accept stocks as payment. I am not in the United States or a US person</span></label>}<label className="check"><input type="checkbox" checked={f.listed} onChange={(e) => up({ listed: e.target.checked })} /><span>Show in the public list of services</span></label>{s && <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => up({ active: e.target.checked })} /><span>Open for payments</span></label>}
    {error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button className="btn blue" disabled={!!busy || !f.name.trim() || !n || (f.pricing === 'metered' && !f.unit.trim())}><Busy on={busy} busy="Saving">Save service</Busy></button></div></form></Dialog>;
}
function Refund({ p, done, onClose }: { p: any; done(): void; onClose(): void }) {
  const { busy, error, run } = useAction();
  return <Dialog title="Refund this payment?" onClose={onClose}><p>{usd(BigInt(p.amount) - BigInt(p.refunded))} goes back to the customer&rsquo;s agent as credits, along with the fee they paid.</p>{error && <p className="err" role="alert">{error}</p>}<div className="row end-row"><button type="button" className="btn stop" disabled={!!busy} onClick={async () => { if (await run('Refunding', async () => { await call('POST', '/refunds', { paymentId: p.id }); done(); }, 'Refunded')) onClose(); }}><Busy on={busy} busy="Refunding">Refund payment</Busy></button></div></Dialog>;
}
