import { decodeErrorResult, encodeFunctionData, getAddress, hashTypedData, isAddress, keccak256, toHex, type Address, type Hex } from 'viem';
import { RovixAccountAbi, RovixReserveAbi, RovixSettlementAbi } from '@contracts/abi';
import { merkleTree, paymentTypedData, receiptLeaf, refFor, voucherTypedData } from '@rovix/sdk';
import { DAY, MONTH, evaluate, windowStart, type PolicyState } from '@/lib/policy';
import { feeFor, formatUsd } from '@/lib/money';
import { db, newId, withLease, type Query, type Row } from './db';
import { env } from './env';
import { getContracts, lower, operator, pub, chainOf } from './chain';
import { ApiError, notFound } from './errors';
import { feeBpsFor } from './fees';
import { L, balances, post } from './ledger';
import { issueReceipt } from './receipts';
import { releaseHold, sync, syncTo } from './sync';

export interface Target { payee: Address; amount: bigint; category: string | null; serviceId: string | null; requestId: string | null; ref: Hex; acceptsCredits: boolean }

/** Work out who gets paid and how much, from a payment request or a plain address. */
export async function resolveTarget(q: Query, input: { requestId?: string; payee?: string; amount?: string; ref?: string }): Promise<Target> {
  if (input.requestId) {
    const [r] = await q(`select r.*, s.category, s.accepts_credits, s.active, p.payout, r.expires_at < now() as expired from payment_requests r join services s on s.id = r.service_id join providers p on p.id = s.provider_id where r.id = $1`, [input.requestId]);
    if (!r) throw notFound('That payment request');
    if (r.status === 'paid') throw new ApiError(409, 'request_paid', 'This payment request has already been paid.');
    if (r.expired) throw new ApiError(410, 'request_expired', 'This payment request has expired. Ask the service for a new one.');
    if (!r.active) throw new ApiError(410, 'service_closed', 'This service is not taking payments.');
    return { payee: lower(r.payout), amount: r.amount, category: r.category, serviceId: r.service_id, requestId: r.id, ref: refFor(r.id), acceptsCredits: r.accepts_credits };
  }
  if (!input.payee || !isAddress(input.payee, { strict: false })) throw new ApiError(400, 'invalid_payee', 'Send a payment request ID, or a payee address and an amount.');
  if (!input.amount || !/^\d{1,18}$/.test(input.amount) || BigInt(input.amount) <= 0n) throw new ApiError(400, 'invalid_amount', 'The amount must be a whole number of USDC base units. 1000000 is $1.');
  const payee = lower(input.payee);
  // Paying a registered provider directly still counts as its category, so category
  // rules cannot be skipped by leaving the request ID out.
  const cats = await q('select distinct s.category from services s join providers p on p.id = s.provider_id where p.payout = $1 and s.active', [payee]);
  return { payee, amount: BigInt(input.amount), category: cats.length === 1 ? cats[0].category : null, serviceId: null, requestId: null, ref: (input.ref as Hex) ?? `0x${'0'.repeat(64)}`, acceptsCredits: false };
}

/** Load everything the rules look at. `agent` must already be locked when money will move. */
export async function policyState(q: Query, agent: Row, rail: 'account' | 'credits', payee: string): Promise<PolicyState> {
  const now = Math.floor(Date.now() / 1000), day = windowStart(now, DAY), month = windowStart(now, MONTH);
  const [acct] = await q('select frozen, hold from accounts where address = $1', [agent.account]);
  const [spent] = await q(
    `select coalesce(sum(amount + fee) filter (where created_at >= to_timestamp($2)), 0)::text as today, coalesce(sum(amount + fee), 0)::text as month
     from payments where agent_id = $1 and status <> 'failed' and created_at >= to_timestamp($3)`, [agent.id, day, month]);
  const [ok] = await q('select 1 from agent_payees where agent_id = $1 and address = $2', [agent.id, payee]);
  let allocated: bigint, reserved: bigint;
  if (rail === 'account') {
    const b = await balances(q, [L.agent(agent.id), L.held(agent.id)]);
    allocated = b.get(L.agent(agent.id))!; reserved = b.get(L.held(agent.id))!;
  } else {
    const id = L.agentCredits(agent.account, agent.signer), b = await balances(q, [id]);
    const [rel] = await q('select amount from credit_releases where account = $1 and signer = $2', [agent.account, agent.signer]);
    reserved = rel ? (rel.amount < b.get(id)! ? rel.amount : b.get(id)!) : 0n;
    allocated = b.get(id)! - reserved;
  }
  return {
    status: agent.held && agent.status === 'active' ? 'suspended' : agent.status, frozen: acct.frozen, hold: acct.hold, signatureValid: true, allocated, reserved,
    perPayment: agent.per_payment, daily: agent.daily, monthly: agent.monthly, spentToday: BigInt(spent.today), spentThisMonth: BigInt(spent.month),
    approvedPayeesOnly: agent.approved_only, payeeApproved: !!ok, categories: agent.categories,
  };
}

const ownerOf = async (q: Query, account: string) => (await q('select owner from accounts where address = $1', [account]))[0].owner as string;

async function loadVoucher(q: Query, agent: Row, payee: string, lock: boolean) {
  if (lock) await q('insert into vouchers (account, signer, payee) values ($1,$2,$3) on conflict do nothing', [agent.account, agent.signer, payee]);
  const [v] = await q(`select * from vouchers where account = $1 and signer = $2 and payee = $3 ${lock ? 'for update' : ''}`, [agent.account, agent.signer, payee]);
  return v ?? { due_amount: 0n, due_fee: 0n };
}

/** Price a payment and return exactly what the agent has to sign. */
export async function quote(agent: Row, input: { rail: 'account' | 'credits'; requestId?: string; payee?: string; amount?: string; ref?: string }) {
  const d = await db(), q = d.query, t = await resolveTarget(q, input);
  if (input.rail === 'credits') await requireCredits(q, t);
  const bps = await feeBpsFor(q, await ownerOf(q, agent.account)), fee = feeFor(t.amount, bps);
  const decision = evaluate(await policyState(q, agent, input.rail, t.payee), { payee: t.payee, category: t.category, amount: t.amount, fee });
  const small = decision.ok && input.rail === 'account' ? await tooSmall(q, agent.account, t.amount) : null;
  const c = await getContracts();
  const base = { rail: input.rail, payee: getAddress(t.payee), amount: t.amount.toString(), fee: fee.toString(), feeBps: bps, total: (t.amount + fee).toString(), requestId: t.requestId, allowed: decision.ok && !small, reason: small ? { check: 'minimum', code: small.code, message: small.message } : decision.ok ? null : { check: decision.check, code: decision.code, message: decision.message } };
  if (input.rail === 'credits') {
    const v = await loadVoucher(q, agent, t.payee, false);
    return { ...base, sign: { reserve: getAddress(c.reserve), holder: getAddress(agent.account), signer: getAddress(agent.signer), payee: base.payee, amount: (v.due_amount + t.amount).toString(), fee: (v.due_fee + fee).toString() } };
  }
  return { ...base, sign: { account: getAddress(agent.account), agentId: agent.chain_id_num.toString(), payee: base.payee, amount: base.amount, maxFee: base.fee, ref: t.ref } };
}

/** Rovix pays the gas for account payments, so very small ones have to use credits. */
const SMALL = 200_000n, SMALL_PER_DAY = 200;
async function tooSmall(q: Query, account: string, amount: bigint): Promise<ApiError | null> {
  const min = env().minPayment;
  if (amount < min) return new ApiError(400, 'below_minimum', `Payments from the account start at ${formatUsd(min)}. Use credits for smaller ones.`, { minimum: min.toString() });
  if (amount >= SMALL) return null;
  const [{ n }] = await q("select count(*)::int as n from payments where account = $1 and rail = 'account' and amount < $2 and created_at > now() - interval '1 day'", [account, SMALL]);
  return n >= SMALL_PER_DAY ? new ApiError(429, 'use_credits', `This account has made ${SMALL_PER_DAY} payments under ${formatUsd(SMALL)} today. Use credits for frequent small payments.`) : null;
}

async function requireCredits(q: Query, t: Target) {
  const [last] = await q("select ok from reconciliations where scope = 'reserve' order by id desc limit 1");
  if (last && !last.ok) throw new ApiError(503, 'credits_on_hold', 'Credit payments are on hold while the reserve is checked. Account payments still work.');
  if (t.serviceId ? t.acceptsCredits : (await q('select 1 from services s join providers p on p.id = s.provider_id where p.payout = $1 and s.accepts_credits and s.active limit 1', [t.payee])).length) return;
  throw new ApiError(400, 'credits_not_accepted', 'This payee does not take credits. Pay from the account instead.');
}

export interface PayInput {
  rail: 'account' | 'credits'; requestId?: string; payee?: string; amount?: string; ref?: string;
  maxFee?: string; nonce?: string; deadline?: number; voucher?: { amount: string; fee: string }; signature: Hex; idempotencyKey?: string;
}

/**
 * Authorize one payment. Runs in a single database transaction with the agent locked,
 * so two requests at once can never both spend the same money.
 */
export async function authorize(agentId: string, input: PayInput): Promise<{ payment: Row; repeated: boolean }> {
  const c = await getContracts(), chainId = env().network.id, d = await db();
  const pre = await d.query('select account from agents where id = $1', [agentId]);
  const owner = await ownerOf(d.query, pre[0].account);
  const bps = await feeBpsFor(d.query, owner); // Reads the chain, so it stays outside the lock.

  return d.tx(async (q) => {
    const [agent] = await q('select * from agents where id = $1 for update', [agentId]);
    // A repeat of a payment we already have returns that payment, whatever has changed since.
    const [same] = input.idempotencyKey || input.rail === 'account'
      ? await q('select * from payments where agent_id = $1 and ((idempotency_key is not null and idempotency_key = $2) or (nonce is not null and nonce = $3))', [agent.id, input.idempotencyKey ?? null, input.rail === 'account' ? (input.nonce ?? null) : null]) : [];
    if (same) {
      const matches = same.rail === input.rail && (input.requestId ? same.request_id === input.requestId : same.payee === input.payee?.toLowerCase() && same.amount.toString() === input.amount);
      if (!matches) throw new ApiError(409, 'idempotency_conflict', 'That idempotency key or nonce was already used for a different payment.');
      return { payment: same, repeated: true };
    }

    if (input.requestId) await q('select id from payment_requests where id = $1 for update', [input.requestId]);
    const t = await resolveTarget(q, input);
    const busy = t.requestId ? await q("select 1 from payments where request_id = $1 and status <> 'failed'", [t.requestId]) : [];
    if (busy.length) throw new ApiError(409, 'request_in_progress', 'This payment request is already being paid.');

    let fee = feeFor(t.amount, bps), signatureValid: boolean, voucher: Row | undefined;
    if (input.rail === 'account') {
      if (!input.nonce || !/^\d{1,78}$/.test(input.nonce) || !input.deadline || !/^\d{1,18}$/.test(input.maxFee ?? '')) throw new ApiError(400, 'invalid_request', 'Account payments need nonce, deadline and maxFee.');
      const maxFee = BigInt(input.maxFee!), left = input.deadline - Date.now() / 1000;
      if (left < 30) throw new ApiError(400, 'deadline_too_soon', 'The deadline must be at least 30 seconds away.');
      if (left > 3600) throw new ApiError(400, 'deadline_too_late', 'The deadline must be within one hour.');
      if (maxFee < fee) throw new ApiError(409, 'fee_changed', 'The fee is higher than the agent agreed to. Ask for a new quote.', { fee: fee.toString() });
      const data = paymentTypedData(chainId, getAddress(agent.account), { agentId: agent.chain_id_num, payee: getAddress(t.payee), amount: t.amount, maxFee, nonce: BigInt(input.nonce), deadline: BigInt(input.deadline), ref: t.ref });
      signatureValid = await verify(agent.signer, data, input.signature);
    } else {
      await requireCredits(q, t);
      voucher = await loadVoucher(q, agent, t.payee, true);
      const want = { amount: voucher!.due_amount + t.amount, fee: voucher!.due_fee + fee };
      if (input.voucher?.amount !== want.amount.toString() || input.voucher?.fee !== want.fee.toString())
        throw new ApiError(409, 'voucher_out_of_date', 'Another payment to this provider came first. Sign the new running total.', { amount: want.amount.toString(), fee: want.fee.toString() });
      signatureValid = await verify(agent.signer, voucherTypedData(chainId, getAddress(c.reserve), { holder: getAddress(agent.account), signer: getAddress(agent.signer), payee: getAddress(t.payee), ...want }), input.signature);
    }

    const decision = evaluate({ ...(await policyState(q, agent, input.rail, t.payee)), signatureValid }, { payee: t.payee, category: t.category, amount: t.amount, fee });
    if (!decision.ok) throw new ApiError(decision.check === 'credentials' ? 401 : 403, decision.code, decision.message, { check: decision.check });

    if (input.rail === 'account') { const small = await tooSmall(q, agent.account, t.amount); if (small) throw small; }

    const id = newId('pay'), credits = input.rail === 'credits';
    const [payment] = await q(
      `insert into payments (id, rail, account, agent_id, signer, payee, service_id, request_id, category, amount, fee, max_fee, nonce, deadline, ref, signature, status, idempotency_key)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) returning *`,
      [id, input.rail, agent.account, agent.id, agent.signer, t.payee, t.serviceId, t.requestId, t.category, t.amount, fee, credits ? fee : BigInt(input.maxFee!), credits ? null : input.nonce, credits ? null : input.deadline, t.ref, input.signature, credits ? 'accepted' : 'authorized', input.idempotencyKey ?? null]);
    if (credits) {
      await q('update vouchers set signed_amount = $4, signed_fee = $5, due_amount = $4, due_fee = $5, signature = $6, updated_at = now() where account = $1 and signer = $2 and payee = $3',
        [agent.account, agent.signer, t.payee, voucher!.due_amount + t.amount, voucher!.due_fee + fee, input.signature]);
      const from = L.agentCredits(agent.account, agent.signer);
      await post(q, { type: 'payment_accepted', account: agent.account, agentId: agent.id, paymentId: id, memo: t.payee, moves: [[from, L.owed(t.payee), t.amount], [from, L.accrued, fee]] });
      if (t.requestId) await q("update payment_requests set status = 'paid', payment_id = $2 where id = $1", [t.requestId, id]);
      await issueReceipt(q, id);
    } else {
      await post(q, { type: 'reservation', account: agent.account, agentId: agent.id, paymentId: id, memo: t.payee, moves: [[L.agent(agent.id), L.held(agent.id), t.amount + fee]] });
    }
    return { payment, repeated: false };
  });
}

async function verify(signer: string, data: any, signature: Hex): Promise<boolean> {
  try { return await pub().verifyHash({ address: getAddress(signer), hash: hashTypedData(data), signature }); } catch { return false; }
}

// ---------------------------------------------------------------------------
// Settlement
// ---------------------------------------------------------------------------

const BATCH = 20;
const pause = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

/** Settle everything waiting. Safe to call from any number of places at once. */
export async function settlePending(): Promise<void> {
  await withLease('settle', 60, async () => {
    await finishSent();
    for (let round = 0; round < 5; round++) {
      const d = await db();
      const rows = await d.query(`select p.*, a.chain_id_num from payments p join agents a on a.id = p.agent_id where p.status = 'authorized' order by p.created_at limit ${BATCH}`);
      if (!rows.length) return;
      const items: { p: Row; item: any }[] = [];
      const c = await getContracts();
      for (const p of rows) {
        const item = { account: getAddress(p.account), payment: { agentId: p.chain_id_num, payee: getAddress(p.payee), amount: p.amount, maxFee: p.max_fee, nonce: BigInt(p.nonce), deadline: p.deadline, ref: p.ref }, fee: p.fee, signature: p.signature };
        const why = await dryRun(c.settlement, item);
        if (why === 'retry') return;
        if (why) await fail(p.id, why.code, why.message); else items.push({ p, item });
      }
      if (!items.length) continue;
      await send('payments', RovixSettlementAbi, 'settle', [items.map((i) => i.item)], 150_000n + 330_000n * BigInt(items.length), { payments: items.map((i) => i.p.id) },
        async (q) => { await q("update payments set status = 'submitted' where id = any($1) and status = 'authorized'", [items.map((i) => i.p.id)]); });
      await finishSent();
    }
  });
}

const REASONS: Record<string, string> = {
  NonceAlreadyUsed: 'This payment was already settled or cancelled.', PaymentExpired: 'The payment was not settled before its deadline.', BadSignature: "The signature does not match the agent's key on chain.",
  AgentNotActive: 'The agent is suspended on chain.', AccountFrozen: 'The owner has frozen this account.', ProtocolPaused: 'Payments are paused.', PayeeNotApproved: 'The owner has not approved this payee.',
  OverPerPaymentLimit: 'This is over the per-payment limit on chain.', OverDailyLimit: 'This is over the daily budget on chain.', OverMonthlyLimit: 'This is over the 30-day budget on chain.', OverAllocation: 'The agent does not have enough money set aside on chain.', FeeTooHigh: 'The fee is above what the agent agreed to.',
};
const snake = (s: string) => s.replace(/(?<!^)([A-Z])/g, '_$1').toLowerCase();

function reasonFor(data: Hex | undefined): { code: string; message: string } {
  if (data && data !== '0x') { try { const { errorName } = decodeErrorResult({ abi: RovixAccountAbi, data }); if (REASONS[errorName]) return { code: snake(errorName), message: REASONS[errorName] }; } catch {} }
  return { code: 'transfer_refused', message: 'USDC refused the transfer to this payee.' };
}

/** Try the payment without sending it, so one that will fail costs no gas. */
async function dryRun(settlement: Address, item: any): Promise<null | 'retry' | { code: string; message: string }> {
  try {
    await pub().call({ account: settlement, to: item.account, data: encodeFunctionData({ abi: RovixAccountAbi, functionName: 'pay', args: [item.payment, item.fee, item.signature] }) });
    return null;
  } catch (e: any) {
    const data = e?.walk?.((x: any) => typeof x?.data === 'string' || typeof x?.data?.data === 'string')?.data;
    const hex = typeof data === 'string' ? data : data?.data;
    const reverted = /revert/i.test(`${e?.details} ${e?.shortMessage} ${e?.message}`);
    // The network being down says nothing about the payment. Leave it for the next run.
    return reverted ? reasonFor(hex) : 'retry';
  }
}

async function fail(paymentId: string, code: string, message: string) {
  await (await db()).tx(async (q) => {
    const [p] = await q('select * from payments where id = $1 for update', [paymentId]);
    if (!p || (p.status !== 'authorized' && p.status !== 'submitted')) return;
    await q("update payments set status = 'failed', failure_code = $2, failure = $3 where id = $1", [p.id, code, message]);
    await releaseHold(q, p.agent_id, p.account, p.id, p.amount + p.fee);
  });
}

/** Sign, write down, then broadcast. If we crash in between, the record is there to finish. */
async function send(kind: string, abi: any, functionName: string, args: any[], gas: bigint, payload: object, mark: (q: Query) => Promise<void>) {
  const c = await getContracts(), account = operator(), p = pub();
  const [nonce, fees] = await Promise.all([p.getTransactionCount({ address: account.address, blockTag: 'pending' }), p.estimateFeesPerGas()]);
  const raw = await account.signTransaction({ chainId: chainOf().id, type: 'eip1559', to: c.settlement, data: encodeFunctionData({ abi, functionName, args }), gas, nonce, maxFeePerGas: fees.maxFeePerGas * 2n, maxPriorityFeePerGas: fees.maxPriorityFeePerGas });
  const hash = keccak256(raw);
  await (await db()).tx(async (q) => { await q('insert into settlement_txs (hash, kind, raw, payload) values ($1,$2,$3,$4)', [hash, kind, raw, JSON.stringify(payload)]); await mark(q); });
  await broadcast(raw);
  return hash;
}
async function broadcast(raw: Hex) {
  try { await pub().sendRawTransaction({ serializedTransaction: raw }); } catch (e: any) {
    if (!/already known|nonce too low|already imported/i.test(e?.message ?? '')) console.error('broadcast failed, will retry:', e?.shortMessage ?? e?.message);
  }
}

/** Follow up on every transaction we sent, including ones from a run that crashed. */
async function finishSent() {
  const d = await db();
  const sent = await d.query("select *, extract(epoch from now() - created_at)::int as age from settlement_txs where status = 'sent' order by created_at");
  for (const t of sent) {
    let r: any = null;
    for (let i = 0, tries = t.age > 45 ? 2 : 80; i < tries && !r; i++) {
      r = await pub().getTransactionReceipt({ hash: t.hash }).catch(() => null);
      if (!r) await pause(env().network.id === 31337 ? 60 : 350);
    }
    if (!r) {
      await broadcast(t.raw);
      // Every payment inside has a deadline of at most an hour. Past that, it cannot settle.
      if (t.age > 3900) {
        await d.query("update settlement_txs set status = 'dropped' where hash = $1", [t.hash]);
        for (const id of t.payload.payments ?? []) await fail(id, 'payment_expired', REASONS.PaymentExpired);
      }
      continue;
    }
    const synced = await syncTo(r.blockNumber);
    if (synced.synced < r.blockNumber) continue; // Finish on a later run, once the ledger has caught up.
    if (t.kind === 'payments') {
      const failed = new Map<string, Hex>();
      const { parseEventLogs } = await import('viem');
      for (const e of parseEventLogs({ abi: RovixSettlementAbi, logs: r.logs, eventName: 'PaymentFailed' }) as any[]) failed.set(`${lower(e.args.account)}:${e.args.agentId}:${e.args.nonce}`, e.args.reason);
      const left = await d.query("select p.id, p.account, p.nonce, a.chain_id_num from payments p join agents a on a.id = p.agent_id where p.id = any($1) and p.status = 'submitted'", [t.payload.payments]);
      for (const p of left) {
        const why = reasonFor(failed.get(`${p.account}:${p.chain_id_num}:${BigInt(p.nonce)}`));
        if (r.status !== 'success') { await d.query("update payments set status = 'authorized' where id = $1 and status = 'submitted'", [p.id]); continue; }
        await fail(p.id, why.code, why.message);
      }
    }
    await d.query("update settlement_txs set status = 'mined' where hash = $1", [t.hash]);
  }
}

const stillSending = async (kind: string) => (await (await db()).query("select 1 from settlement_txs where status = 'sent' and kind = $1", [kind])).length > 0;

/** Pay providers what agents owe them in credits. One transaction covers any number of payments. */
export async function collectCredits(opts: { payee?: string; minimum?: bigint; maxAgeMinutes?: number } = {}): Promise<number> {
  const minimum = opts.minimum ?? 1_000_000n, age = opts.maxAgeMinutes ?? 60;
  return (await withLease('settle', 60, async () => {
    await finishSent();
    const d = await db(), c = await getContracts();
    if (await stillSending('credits')) return 0;
    const rows = await d.query(
      `select * from vouchers where due_amount > claimed_amount and signature is not null and ($1::text is null or payee = $1)
       and (collect_requested or due_amount - claimed_amount >= case when $1::text is not null or updated_at < now() - make_interval(mins => $3) then least($2::bigint, $4::bigint) else $2::bigint end) order by updated_at limit ${BATCH}`, [opts.payee ?? null, minimum, age, env().minPayment]);
    const items: any[] = [];
    for (const v of rows) {
      const item = { voucher: { holder: getAddress(v.account), signer: getAddress(v.signer), payee: getAddress(v.payee), amount: v.signed_amount, fee: v.signed_fee }, amount: BigInt(v.due_amount) - BigInt(v.claimed_amount), fee: v.due_fee > v.claimed_fee ? BigInt(v.due_fee) - BigInt(v.claimed_fee) : 0n, signature: v.signature };
      try {
        await pub().call({ account: c.settlement, to: c.reserve, data: encodeFunctionData({ abi: RovixReserveAbi, functionName: 'claim', args: [item.voucher, item.amount, item.fee, item.signature] }) });
        items.push(item);
      } catch (e: any) { console.error('cannot collect from', v.account, 'for', v.payee, e?.shortMessage); }
    }
    if (!items.length) return 0;
    await send('credits', RovixSettlementAbi, 'claimCredits', [items], 150_000n + 330_000n * BigInt(items.length), { count: items.length }, async () => {});
    await finishSent();
    return items.length;
  })) ?? 0;
}

/** Anchor new receipts on chain as one Merkle root. */
export async function anchorReceipts(minimum = 1): Promise<number> {
  return (await withLease('settle', 60, async () => {
    await finishSent();
    const d = await db(), c = await getContracts();
    if (await stillSending('receipts')) return 0;
    // Finish an earlier batch first: its rows are numbered but may not be on chain yet.
    const onChain = Number(await pub().readContract({ address: c.settlement, abi: RovixSettlementAbi, functionName: 'receiptBatches' }));
    let rows = await d.query('select id, hash from receipts where batch = $1 order by position', [onChain]);
    if (!rows.length) {
      rows = await d.query('select id, hash from receipts where batch is null order by created_at, id limit 5000');
      if (rows.length < minimum) return 0;
      await d.query('update receipts r set batch = $1, position = t.n from (select id, (row_number() over (order by ord) - 1)::int as n from unnest($2::text[]) with ordinality as u(id, ord)) t where t.id = r.id', [onChain, rows.map((r) => r.id)]);
    }
    const { root } = merkleTree(rows.map((r) => receiptLeaf(r.hash)));
    await send('receipts', RovixSettlementAbi, 'commitReceipts', [root, BigInt(rows.length)], 200_000n, { batch: onChain, count: rows.length }, async () => {});
    await finishSent();
    return rows.length;
  })) ?? 0;
}

/** Wait for a payment to reach a final state, for callers who want the answer inline. */
export async function waitForPayment(id: string, ms: number): Promise<Row> {
  const d = await db(), until = Date.now() + ms;
  for (;;) {
    await settlePending();
    const [p] = await d.query('select * from payments where id = $1', [id]);
    if (!p || !['authorized', 'submitted'].includes(p.status) || Date.now() > until) return p;
    await pause(env().network.id === 31337 ? 80 : 500);
  }
}

export const randomNonce = () => BigInt(toHex(crypto.getRandomValues(new Uint8Array(16)))).toString();
export { sync };
