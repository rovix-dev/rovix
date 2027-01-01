import { decodeErrorResult, encodeFunctionData, getAddress, hashTypedData, isAddress, keccak256, parseAbi, parseTransaction, toHex, zeroAddress, zeroHash, type Address, type Hex } from 'viem';
import { RovixAccountAbi, RovixDeskAbi, RovixEarnAbi, RovixReserveAbi, RovixSettlementAbi, RovixSharesV2Abi as RovixSharesAbi, RovixVaultV2Abi as RovixVaultAbi } from '@contracts/abi';
import { merkleTree, paymentTypedData, receiptLeaf, refFor, sharePaymentTypedData, stockPaymentTypedData, voucherTypedData } from '@rovix/sdk';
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
import { budgetOf, offer } from './stocks';
import { belowLine, hub, lineOf, linesOn, shareOffer, sharesOpen, vaultHoldings, vaultOf } from './shares';
import { worth } from './stocks';
import { AI_WAITING, aiFromEarnings } from './views';
import { chargeEarnings, releaseCharge } from './earn';
import { recordTrade, wouldRefuse } from './desks';
import { postStatements, reputationAbi } from './identity';
import { SITE } from '@/content/site';

/** 'stock' sells what the account itself holds. 'shares' pays from the account's vault, in the stock or by selling it. */
type Rail = 'account' | 'credits' | 'stock' | 'shares';

export interface Target { payee: Address; amount: bigint; category: string | null; serviceId: string | null; requestId: string | null; ref: Hex; acceptsCredits: boolean; stocks: string[] | null }

/** Work out who gets paid and how much, from a payment request or a plain address. */
export async function resolveTarget(q: Query, input: { requestId?: string; payee?: string; amount?: string; ref?: string }): Promise<Target> {
  if (input.requestId) {
    const [r] = await q(`select r.*, s.category, s.accepts_credits, s.stocks, s.active, p.payout, r.expires_at < now() as expired from payment_requests r join services s on s.id = r.service_id join providers p on p.id = s.provider_id where r.id = $1`, [input.requestId]);
    if (!r) throw notFound('That payment request');
    if (r.status === 'paid') throw new ApiError(409, 'request_paid', 'This payment request has already been paid.');
    if (r.expired) throw new ApiError(410, 'request_expired', 'This payment request has expired. Ask the service for a new one.');
    if (!r.active) throw new ApiError(410, 'service_closed', 'This service is not taking payments.');
    return { payee: lower(r.payout), amount: r.amount, category: r.category, serviceId: r.service_id, requestId: r.id, ref: refFor(r.id), acceptsCredits: r.accepts_credits, stocks: r.stocks?.length ? r.stocks : null };
  }
  if (!input.payee || !isAddress(input.payee, { strict: false })) throw new ApiError(400, 'invalid_payee', 'Send a payment request ID, or a payee address and an amount.');
  if (!input.amount || !/^\d{1,18}$/.test(input.amount) || BigInt(input.amount) <= 0n) throw new ApiError(400, 'invalid_amount', 'The amount must be a whole number of USDC base units. 1000000 is $1.');
  const payee = lower(input.payee);
  // Paying a registered provider directly still counts as its category, so category
  // rules cannot be skipped by leaving the request ID out.
  const cats = await q('select distinct s.category from services s join providers p on p.id = s.provider_id where p.payout = $1 and s.active', [payee]);
  return { payee, amount: BigInt(input.amount), category: cats.length === 1 ? cats[0].category : null, serviceId: null, requestId: null, ref: (input.ref as Hex) ?? `0x${'0'.repeat(64)}`, acceptsCredits: false, stocks: null };
}

/** Load everything the rules look at. `agent` must already be locked when money will move. */
export async function policyState(q: Query, agent: Row, rail: Rail, payee: string, stockWorth = 0n): Promise<PolicyState & { aiToday: bigint }> {
  const now = Math.floor(Date.now() / 1000), day = windowStart(now, DAY), month = windowStart(now, MONTH);
  const [acct] = await q('select frozen, hold from accounts where address = $1', [agent.account]);
  const [spent] = await q(
    `select coalesce(sum(amount + fee) filter (where created_at >= to_timestamp($2)), 0)::text as today, coalesce(sum(amount + fee), 0)::text as month, (select ${AI_WAITING} from agents a where a.id = $1)::text as ai, (select ${aiFromEarnings('to_timestamp($2)')} from agents a where a.id = $1)::text as earned_today, (select ${aiFromEarnings('to_timestamp($3)')} from agents a where a.id = $1)::text as earned_month, coalesce(sum(amount) filter (where rail = 'models' and created_at >= to_timestamp($2)), 0)::text as charged_today
     from payments where agent_id = $1 and status <> 'failed' and created_at >= to_timestamp($3)`, [agent.id, day, month]);
  const [ok] = await q('select 1 from agent_payees where agent_id = $1 and address = $2', [agent.id, payee]);
  let allocated: bigint, reserved: bigint;
  if (rail === 'stock' || rail === 'shares') { allocated = stockWorth; reserved = 0n; } else if (rail === 'account') {
    const b = await balances(q, [L.agent(agent.id), L.held(agent.id), L.ai(agent.id)]);
    allocated = b.get(L.agent(agent.id))!; reserved = b.get(L.held(agent.id))! + b.get(L.ai(agent.id))!;
  } else {
    const id = L.agentCredits(agent.account, agent.signer), b = await balances(q, [id]);
    const [rel] = await q('select amount from credit_releases where account = $1 and signer = $2', [agent.account, agent.signer]);
    reserved = rel ? (rel.amount < b.get(id)! ? rel.amount : b.get(id)!) : 0n;
    allocated = b.get(id)! - reserved;
  }
  return {
    status: agent.held && agent.status === 'active' ? 'suspended' : agent.status, frozen: acct.frozen, hold: acct.hold, signatureValid: true, allocated, reserved,
    perPayment: agent.per_payment, daily: agent.daily, monthly: agent.monthly, spentToday: BigInt(spent.today) + BigInt(spent.ai) + BigInt(spent.earned_today), spentThisMonth: BigInt(spent.month) + BigInt(spent.ai) + BigInt(spent.earned_month),
    approvedPayeesOnly: agent.approved_only, payeeApproved: !!ok, categories: agent.categories,
    aiToday: BigInt(spent.charged_today) + BigInt(spent.ai) + BigInt(spent.earned_today),
  };
}

const ownerOf = async (q: Query, account: string) => (await q('select owner from accounts where address = $1', [account]))[0].owner as string;

async function loadVoucher(q: Query, agent: Row, payee: string, lock: boolean) {
  if (lock) await q('insert into vouchers (account, signer, payee) values ($1,$2,$3) on conflict do nothing', [agent.account, agent.signer, payee]);
  const [v] = await q(`select * from vouchers where account = $1 and signer = $2 and payee = $3 ${lock ? 'for update' : ''}`, [agent.account, agent.signer, payee]);
  return v ?? { due_amount: 0n, due_fee: 0n };
}

/** Too little money reads differently where the owner's line is the reason. */
const said = (d: ReturnType<typeof evaluate>, share: { symbol: string; spendable: bigint; lined: boolean } | null): typeof d => (!d.ok && d.code === 'insufficient_funds' && share?.lined ? { ...d, code: 'below_line', message: belowLine(share) } : d);

/** Price a payment and return exactly what the agent has to sign. */
export async function quote(agent: Row, input: { rail: Rail; stock?: string; stocks?: string[]; inStock?: boolean; requestId?: string; payee?: string; amount?: string; ref?: string }) {
  const d = await db(), q = d.query, t = await resolveTarget(q, input);
  if (input.rail === 'credits') await requireCredits(q, t);
  const bps = await feeBpsFor(q, await ownerOf(q, agent.account)), fee = feeFor(t.amount, bps);
  const sale = input.rail === 'stock' ? await offer(q, agent, t.amount + fee, input.stock) : null;
  const share = input.rail === 'shares' ? await shareOffer(q, agent, t.amount, fee, { order: input.stocks?.length ? input.stocks : input.stock ? [input.stock] : undefined, accepted: t.stocks, inStock: input.inStock }) : null;
  const decision = said(evaluate(await policyState(q, agent, input.rail, t.payee, (sale ?? share)?.spendable), { payee: t.payee, category: t.category, amount: t.amount, fee }), share);
  const small = !decision.ok || input.rail === 'credits' ? null : sale || (share && !share.inStock) ? await tooSmallToSell(q, agent, t) : await tooSmall(q, agent, t);
  const c = await getContracts();
  const base = { rail: input.rail, payee: getAddress(t.payee), amount: t.amount.toString(), fee: fee.toString(), feeBps: bps, total: (t.amount + fee).toString(), requestId: t.requestId, allowed: decision.ok && !small, reason: small ? { check: 'minimum', code: small.code, message: small.message } : decision.ok ? null : { check: decision.check, code: decision.code, message: decision.message } };
  if (input.rail === 'credits') {
    const v = await loadVoucher(q, agent, t.payee, false);
    return { ...base, sign: { reserve: getAddress(c.reserve), holder: getAddress(agent.account), signer: getAddress(agent.signer), payee: base.payee, amount: (v.due_amount + t.amount).toString(), fee: (v.due_fee + fee).toString() } };
  }
  return { ...base, sign: { account: getAddress(agent.account), agentId: agent.chain_id_num.toString(), payee: base.payee, amount: base.amount, maxFee: base.fee, ref: t.ref, ...(sale ? { stock: getAddress(sale.token), symbol: sale.symbol, maxIn: sale.maxIn.toString() } : {}), ...(share ? { vault: share.vault, stock: share.token, symbol: share.symbol, maxIn: share.maxIn.toString(), inStock: share.inStock } : {}) } };
}

/** Rovix pays the gas for account payments, so very small ones have to use credits. */
const SMALL = 200_000n, SMALL_PER_DAY = 200;
/** Money an agent moves to its own wallet, for services that only take standard x402. It may be small, so that it fits inside small limits. */
const isTopUp = (agent: Row, t: { payee: string }) => t.payee === lower(agent.signer), CENT = 10_000n;
async function tooSmall(q: Query, agent: Row, t: { payee: string; amount: bigint }): Promise<ApiError | null> {
  const min = isTopUp(agent, t) ? CENT : env().minPayment, { amount } = t, { account } = agent;
  if (amount < min) return new ApiError(400, 'below_minimum', `Payments from the account start at ${formatUsd(min)}. Use credits for smaller ones.`, { minimum: min.toString() });
  if (amount >= SMALL) return null;
  const [{ n }] = await q("select count(*)::int as n from payments where account = $1 and (rail = 'account' or (rail = 'shares' and in_stock)) and amount < $2 and created_at > now() - interval '1 day'", [account, SMALL]);
  return n >= SMALL_PER_DAY ? new ApiError(429, 'use_credits', `This account has made ${SMALL_PER_DAY} payments under ${formatUsd(SMALL)} today. Use credits for frequent small payments.`) : null;
}

/** Selling a stock takes more gas than a plain payment, and Rovix pays it. */
const SMALL_SALE = 500_000n, SMALL_SALES_PER_DAY = 30, USUAL_TOP_UP = 100_000n;
const smallSales = async (q: Query, account: string): Promise<number> => (await q("select count(*)::int as n from payments where account = $1 and (rail = 'stock' or (rail = 'shares' and not in_stock)) and status <> 'failed' and amount < $2 and created_at > now() - interval '1 day'", [account, SMALL_SALE]))[0].n;
async function tooSmallToSell(q: Query, agent: Row, t: { payee: string; amount: bigint }): Promise<ApiError | null> {
  const least = isTopUp(agent, t) ? CENT : env().minPayment;
  if (t.amount < least) return new ApiError(400, 'below_minimum', `Payments from a stock start at ${formatUsd(least)}.`, { minimum: least.toString() });
  if (t.amount >= SMALL_SALE || (await smallSales(q, agent.account)) < SMALL_SALES_PER_DAY) return null;
  return new ApiError(429, 'below_minimum', `This account has sold stock for less than ${formatUsd(SMALL_SALE)} ${SMALL_SALES_PER_DAY} times in a day. Sales of ${formatUsd(SMALL_SALE)} or more still work.`, { minimum: SMALL_SALE.toString() });
}

/** How much an agent should move to its own wallet at a time: enough for several calls, and never more than its limits or its money allow. */
export async function topUps(q: Query, agent: Row, room: bigint, usdc: bigint, stock: bigint | null) {
  const bps = await feeBpsFor(q, await ownerOf(q, agent.account)), min = (...xs: bigint[]) => xs.reduce((a, b) => (a < b ? a : b));
  const fits = (n: bigint) => { let x = (n * 10_000n) / BigInt(10_000 + bps); while (x > 0n && x + feeFor(x, bps) > n) x--; return x; }, size = (usual: bigint, money: bigint) => { const x = min(usual, fits(min(room, money))); return x > CENT ? x : CENT; };
  return { minimumPayment: size(env().minPayment, usdc), minimumSale: size((await smallSales(q, agent.account)) < SMALL_SALES_PER_DAY ? USUAL_TOP_UP : SMALL_SALE, stock ?? room) };
}

async function requireCredits(q: Query, t: Target) {
  const [last] = await q("select ok from reconciliations where scope = 'reserve' order by id desc limit 1");
  if (last && !last.ok) throw new ApiError(503, 'credits_on_hold', 'Credit payments are on hold while the reserve is checked. Account payments still work.');
  if (t.serviceId ? t.acceptsCredits : (await q('select 1 from services s join providers p on p.id = s.provider_id where p.payout = $1 and s.accepts_credits and s.active limit 1', [t.payee])).length) return;
  throw new ApiError(400, 'credits_not_accepted', 'This payee does not take credits. Pay from the account instead.');
}

export interface PayInput {
  rail: Rail; stock?: string; maxIn?: string; inStock?: boolean; requestId?: string; payee?: string; amount?: string; ref?: string;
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

  // The price and what the account holds come from the chain too. The contract checks them again when it sells.
  const signsNonce = input.rail !== 'credits', sale = input.rail === 'stock' ? await saleFor(d.query, agentId, input, bps) : null, share = input.rail === 'shares' ? await shareFor(d.query, agentId, input, bps) : null;

  return d.tx(async (q) => {
    const [agent] = await q('select * from agents where id = $1 for update', [agentId]);
    // A repeat of a payment we already have returns that payment, whatever has changed since.
    const [same] = input.idempotencyKey || signsNonce
      ? await q('select * from payments where agent_id = $1 and ((idempotency_key is not null and idempotency_key = $2) or (nonce is not null and nonce = $3))', [agent.id, input.idempotencyKey ?? null, signsNonce ? (input.nonce ?? null) : null]) : [];
    // One that failed can be tried again under the same name, once the first can no longer settle by some other way.
    const over = same?.status === 'failed' && same.idempotency_key !== null && same.idempotency_key === input.idempotencyKey && (!same.sent || (same.deadline !== null && Number(same.deadline) < Date.now() / 1000));
    if (over) await q('update payments set idempotency_key = null where id = $1', [same.id]);
    if (same && !over) {
      const matches = same.rail === input.rail && (input.requestId ? same.request_id === input.requestId : same.payee === input.payee?.toLowerCase() && same.amount.toString() === input.amount);
      if (!matches) throw new ApiError(409, 'idempotency_conflict', 'That idempotency key or nonce was already used for a different payment.');
      return { payment: same, repeated: true };
    }

    if (input.requestId) await q('select id from payment_requests where id = $1 for update', [input.requestId]);
    const t = await resolveTarget(q, input);
    const busy = t.requestId ? await q("select 1 from payments where request_id = $1 and status <> 'failed'", [t.requestId]) : [];
    if (busy.length) throw new ApiError(409, 'request_in_progress', 'This payment request is already being paid.');

    let fee = feeFor(t.amount, bps), signatureValid: boolean, voucher: Row | undefined;
    if (signsNonce) {
      if (!input.nonce || !/^\d{1,78}$/.test(input.nonce) || !input.deadline || !/^\d{1,18}$/.test(input.maxFee ?? '')) throw new ApiError(400, 'invalid_request', 'Account payments need nonce, deadline and maxFee.');
      const maxFee = BigInt(input.maxFee!), left = input.deadline - Date.now() / 1000;
      if (left < 30) throw new ApiError(400, 'deadline_too_soon', 'The deadline must be at least 30 seconds away.');
      if (left > 3600) throw new ApiError(400, 'deadline_too_late', 'The deadline must be within one hour.');
      if (maxFee < fee) throw new ApiError(409, 'fee_changed', 'The fee is higher than the agent agreed to. Ask for a new quote.', { fee: fee.toString() });
      const m = { agentId: agent.chain_id_num, payee: getAddress(t.payee), amount: t.amount, maxFee, nonce: BigInt(input.nonce), deadline: BigInt(input.deadline), ref: t.ref };
      const data = share ? sharePaymentTypedData(chainId, share.vault, { ...m, stock: share.token, maxIn: share.maxIn, inStock: share.inStock }) : sale ? stockPaymentTypedData(chainId, getAddress(agent.account), { ...m, stock: getAddress(sale.token), maxIn: sale.maxIn }) : paymentTypedData(chainId, getAddress(agent.account), m);
      signatureValid = await verify(agent.signer, data, input.signature);
    } else {
      await requireCredits(q, t);
      voucher = await loadVoucher(q, agent, t.payee, true);
      const want = { amount: voucher!.due_amount + t.amount, fee: voucher!.due_fee + fee };
      if (input.voucher?.amount !== want.amount.toString() || input.voucher?.fee !== want.fee.toString())
        throw new ApiError(409, 'voucher_out_of_date', 'Another payment to this provider came first. Sign the new running total.', { amount: want.amount.toString(), fee: want.fee.toString() });
      signatureValid = await verify(agent.signer, voucherTypedData(chainId, getAddress(c.reserve), { holder: getAddress(agent.account), signer: getAddress(agent.signer), payee: getAddress(t.payee), ...want }), input.signature);
    }

    const decision = said(evaluate({ ...(await policyState(q, agent, input.rail, t.payee, (sale ?? share)?.spendable)), signatureValid }, { payee: t.payee, category: t.category, amount: t.amount, fee }), share);
    if (!decision.ok) throw new ApiError(decision.check === 'credentials' ? 401 : 403, decision.code, decision.message, { check: decision.check });

    if (sale) { const small = await tooSmallToSell(q, agent, t); if (small) throw small; if (sale.maxIn > sale.units) throw new ApiError(403, 'over_stock_budget', `The agent may not sell that much ${sale.symbol}.`); }
    if (share) { if (share.maxIn > share.free) throw new ApiError(403, 'over_stock_budget', `The agent may not use that much ${share.symbol}.`); if (!share.inStock) { const small = await tooSmallToSell(q, agent, t); if (small) throw small; } }
    if (input.rail === 'account' || share?.inStock) { const small = await tooSmall(q, agent, t); if (small) throw small; }

    const id = newId('pay'), credits = input.rail === 'credits';
    const [payment] = await q(
      `insert into payments (id, rail, account, agent_id, signer, payee, service_id, request_id, category, amount, fee, max_fee, nonce, deadline, ref, signature, status, idempotency_key, stock, max_in, in_stock)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) returning *`,
      [id, input.rail, agent.account, agent.id, agent.signer, t.payee, t.serviceId, t.requestId, t.category, t.amount, fee, credits ? fee : BigInt(input.maxFee!), credits ? null : input.nonce, credits ? null : input.deadline, t.ref, input.signature, credits ? 'accepted' : 'authorized', input.idempotencyKey ?? null, (sale ?? share) ? lower((sale ?? share)!.token) : null, (sale ?? share)?.maxIn.toString() ?? null, !!share?.inStock]);
    if (credits) {
      await q('update vouchers set signed_amount = $4, signed_fee = $5, due_amount = $4, due_fee = $5, signature = $6, updated_at = now() where account = $1 and signer = $2 and payee = $3',
        [agent.account, agent.signer, t.payee, voucher!.due_amount + t.amount, voucher!.due_fee + fee, input.signature]);
      const from = L.agentCredits(agent.account, agent.signer);
      await post(q, { type: 'payment_accepted', account: agent.account, agentId: agent.id, paymentId: id, memo: t.payee, moves: [[from, L.owed(t.payee), t.amount], [from, L.accrued, fee]] });
      if (t.requestId) await q("update payment_requests set status = 'paid', payment_id = $2 where id = $1", [t.requestId, id]);
      await issueReceipt(q, id);
    } else if (!sale && !share) {
      await post(q, { type: 'reservation', account: agent.account, agentId: agent.id, paymentId: id, memo: t.payee, moves: [[L.agent(agent.id), L.held(agent.id), t.amount + fee]] });
    }
    return { payment, repeated: false };
  });
}

/** What a stock payment would sell, read before the agent is locked. */
async function saleFor(q: Query, agentId: string, input: PayInput, bps: number) {
  if (!input.stock || !/^\d{1,40}$/.test(input.maxIn ?? '') || input.maxIn === '0') throw new ApiError(400, 'invalid_request', 'Payments from a stock need stock and maxIn.');
  const [agent] = await q('select * from agents where id = $1', [agentId]), t = await resolveTarget(q, input), o = await offer(q, agent, t.amount + feeFor(t.amount, bps), input.stock), budget = await budgetOf(agent.account, agent.chain_id_num, o.token);
  return { ...o, maxIn: BigInt(input.maxIn!), units: budget };
}

/** The same for a vault: the stock and the way it pays are the ones that were signed, and they are checked again here. */
async function shareFor(q: Query, agentId: string, input: PayInput, bps: number) {
  if (!input.stock || !/^\d{1,40}$/.test(input.maxIn ?? '') || input.maxIn === '0' || input.inStock === undefined) throw new ApiError(400, 'invalid_request', 'Payments from a vault need stock, maxIn and inStock.');
  const [agent] = await q('select * from agents where id = $1', [agentId]), t = await resolveTarget(q, input), o = await shareOffer(q, agent, t.amount, feeFor(t.amount, bps), { order: [input.stock], accepted: t.stocks, inStock: input.inStock });
  return { ...o, maxIn: BigInt(input.maxIn!) };
}

async function verify(signer: string, data: any, signature: Hex): Promise<boolean> {
  try { return await pub().verifyHash({ address: getAddress(signer), hash: hashTypedData(data), signature }); } catch { return false; }
}

// ---------------------------------------------------------------------------
// Settlement
// ---------------------------------------------------------------------------

const BATCH = 20, VAULT_BATCH = 10;
const pause = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

/** Settle everything waiting. Safe to call from any number of places at once. */
export async function settlePending(): Promise<void> {
  await withLease('settle', 60, async () => {
    await finishSent();
    for (let round = 0; round < 5; round++) {
      const d = await db();
      const rows = await d.query(`select p.*, a.chain_id_num from payments p join agents a on a.id = p.agent_id where p.status = 'authorized' and p.rail in ('account','stock','shares') order by p.solo, p.created_at limit ${BATCH}`).then((all) => (all[0]?.solo ? all.slice(0, 1) : all.filter((p) => !p.solo)));
      if (!rows.length) return;
      let unsure = 0;
      const items: { p: Row; item: any }[] = [], shares: { p: Row; item: any }[] = [];
      const c = await getContracts();
      for (const p of rows) {
        if (p.rail === 'shares') {
          const item = { vault: await vaultOf(p.account), payment: { agentId: p.chain_id_num, payee: getAddress(p.payee), amount: p.amount, maxFee: p.max_fee, nonce: BigInt(p.nonce), deadline: p.deadline, ref: p.ref, stock: getAddress(p.stock), maxIn: BigInt(p.max_in), inStock: p.in_stock }, fee: p.fee, signature: p.signature };
          const why = await tryVault(item.vault, 'pay', [item.payment, item.fee, item.signature]);
          if (why === 'retry') unsure++; else if (why) await fail(p.id, why.code, why.message); else shares.push({ p, item });
          continue;
        }
        const item = { account: getAddress(p.account), payment: { agentId: p.chain_id_num, payee: getAddress(p.payee), amount: p.amount, maxFee: p.max_fee, nonce: BigInt(p.nonce), deadline: p.deadline, ref: p.ref }, fee: p.fee, signature: p.signature, stock: p.stock ? getAddress(p.stock) : zeroAddress, maxIn: p.max_in ? BigInt(p.max_in) : 0n };
        const why = await dryRun(c.settlement, item);
        if (why === 'retry') { unsure++; continue; }
        if (why) await fail(p.id, why.code, why.message); else items.push({ p, item });
      }
      if (!items.length && !shares.length) { if (unsure) return; continue; }
      const sent = (some: { p: Row }[]) => async (q: Query) => { await q("update payments set status = 'submitted', sent = true where id = any($1) and status = 'authorized'", [some.map((i) => i.p.id)]); };
      // One transaction may only use so much gas, and each of these can sell a stock.
      for (let i = 0; i < shares.length; i += VAULT_BATCH) { const some = shares.slice(i, i + VAULT_BATCH); await send('payments', RovixSharesAbi, 'settle', [some.map((x) => x.item)], 200_000n + 1_150_000n * BigInt(some.length), { payments: some.map((x) => x.p.id) }, sent(some), hub()); }
      if (items.length) await send('payments', RovixSettlementAbi, 'settle', [items.map((i) => i.item)], 200_000n + items.reduce((g, i) => g + (i.p.stock ? 1_000_000n : 330_000n), 0n), { payments: items.map((i) => i.p.id) }, sent(items));
      await finishSent();
    }
  });
}

const REASONS: Record<string, string> = {
  NonceAlreadyUsed: 'This payment was already settled or cancelled.', PaymentExpired: 'The payment was not settled before its deadline.', BadSignature: "The signature does not match the agent's key on chain.",
  AgentNotActive: 'The agent is suspended on chain.', AccountFrozen: 'The owner has frozen this account.', ProtocolPaused: 'Payments are paused.', PayeeNotApproved: 'The owner has not approved this payee.',
  OverModelsLimit: 'This is over the daily AI limit on chain.', OverPerPaymentLimit: 'This is over the per-payment limit on chain.', OverDailyLimit: 'This is over the daily budget on chain.', OverMonthlyLimit: 'This is over the 30-day budget on chain.', OverAllocation: 'The agent does not have enough money set aside on chain.', OverStockBudget: 'The agent may not sell that much of this stock.', BelowLine: 'The owner lets agents spend only what this stock has gained, and this is more than that.', StalePrice: 'There is no recent price for this stock, so it was not sold.', PriceTooFar: 'The stock could not be sold close enough to its price.', StockSoldShort: 'The stock sale did not raise enough.', NotListed: 'Rovix cannot sell this stock.', ModelsNotAllowed: 'The owner has not let this agent use AI models.', FeeTooHigh: 'The fee is above what the agent agreed to.',
};
const snake = (s: string) => s.replace(/(?<!^)([A-Z])/g, '_$1').toLowerCase();

function reasonFor(data: Hex | undefined, abi: any = RovixAccountAbi): { code: string; message: string } {
  if (data && data !== '0x') { try { const { errorName } = decodeErrorResult({ abi, data }) as { errorName: string }; if (REASONS[errorName]) return { code: snake(errorName), message: REASONS[errorName] }; } catch {} }
  return { code: 'transfer_refused', message: abi === RovixAccountAbi ? 'USDC refused the transfer to this payee.' : 'The transfer was refused. The vault may hold too little of this stock, or its issuer may not allow this payee.' };
}

/** The same rehearsal for a vault, as the hub would call it. */
async function tryVault(vault: Address, functionName: string, args: unknown[]): Promise<null | 'retry' | { code: string; message: string }> {
  try { await pub().call({ account: hub(), to: vault, gas: 2_500_000n, data: encodeFunctionData({ abi: RovixVaultAbi, functionName, args } as any) }); return null; } catch (e) { return refusal(e, RovixVaultAbi); }
}

/** Try the payment without sending it, so one that will fail costs no gas. */
async function dryRun(settlement: Address, item: any): Promise<null | 'retry' | { code: string; message: string }> {
  try {
    // With a ceiling, so a key that burns gas is caught here and not in the transaction.
    await pub().call({ account: settlement, to: item.account, gas: item.stock === zeroAddress ? 1_000_000n : 2_500_000n, data: item.stock === zeroAddress ? encodeFunctionData({ abi: RovixAccountAbi, functionName: 'pay', args: [item.payment, item.fee, item.signature] }) : encodeFunctionData({ abi: RovixAccountAbi, functionName: 'payWithStock', args: [item.payment, item.fee, item.stock, item.maxIn, item.signature] }) });
    return null;
  } catch (e) { return refusal(e, RovixAccountAbi); }
}
function refusal(e: any, abi: any): 'retry' | { code: string; message: string } {
  const data = e?.walk?.((x: any) => typeof x?.data === 'string' || typeof x?.data?.data === 'string')?.data;
  const hex = typeof data === 'string' ? data : data?.data;
  const reverted = /revert|out of gas|gas required exceeds|gas limit|invalid opcode|OutOfGas/i.test(`${e?.details} ${e?.shortMessage} ${e?.message}`);
  // The network being down says nothing about the payment. Leave it for the next run.
  return reverted ? reasonFor(hex, abi) : 'retry';
}

async function fail(paymentId: string, code: string, message: string) {
  await (await db()).tx(async (q) => {
    const [p] = await q('select * from payments where id = $1 for update', [paymentId]);
    if (!p || (p.status !== 'authorized' && p.status !== 'submitted')) return;
    await q("update payments set status = 'failed', failure_code = $2, failure = $3 where id = $1", [p.id, code, message]);
    if (p.rail === 'models') await q('update ai_calls set charge_id = null where charge_id = $1', [p.id]); // Still owed. Tried again later.
    if (p.rail === 'account') await releaseHold(q, p.agent_id, p.account, p.id, p.amount + p.fee);
  });
}

/** Sign, write down, then broadcast. If we crash in between, the record is there to finish. */
async function send(kind: string, abi: any, functionName: string, args: any[], gas: bigint, payload: object, mark: (q: Query) => Promise<void>, to?: Address) {
  const c = await getContracts(), account = operator(), p = pub();
  const [nonce, fees] = await Promise.all([p.getTransactionCount({ address: account.address, blockTag: 'pending' }), p.estimateFeesPerGas()]);
  const raw = await account.signTransaction({ chainId: chainOf().id, type: 'eip1559', to: to ?? c.settlement, data: encodeFunctionData({ abi, functionName, args }), gas, nonce, maxFeePerGas: fees.maxFeePerGas * 2n, maxPriorityFeePerGas: fees.maxPriorityFeePerGas });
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

/** Whether the place in the queue this one was signed for has been used by another. Asked before looking for its receipt once more, so it cannot have slipped in between. */
async function outrun(t: Row): Promise<boolean> {
  const { nonce } = parseTransaction(t.raw as Hex), used = await pub().getTransactionCount({ address: operator().address, blockTag: 'latest' }).catch(() => 0); if (nonce === undefined || used <= nonce) return false;
  await pause(env().network.id === 31337 ? 60 : 3_000); return pub().getTransactionReceipt({ hash: t.hash }).then(() => false, (e) => e?.name === 'TransactionReceiptNotFoundError');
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
    if (!r && (await outrun(t))) {
      // Another transaction took its place in the queue, so it can never go through. What was in it goes again now, not in an hour.
      console.error('replaced in the queue, sending its work again:', t.kind, t.hash); await d.query("update settlement_txs set status = 'dropped' where hash = $1", [t.hash]);
      if (t.kind === 'payments') { await d.query("update payments set status = 'authorized' where id = any($1) and status = 'submitted' and rail <> 'models'", [t.payload.payments]); for (const { id } of await d.query("select id from payments where id = any($1) and status = 'submitted' and rail = 'models'", [t.payload.payments])) await fail(id, 'charge_again', 'Sent again.'); }
      if (t.kind === 'earn') await releaseCharge(d.query, t.payload.refs); if (t.kind === 'trade') await d.tx((q) => recordTrade(q, t.payload.fill, null)); if (t.kind === 'statement') await d.query('update statements set sent_at = null where id = $1', [t.payload.statement]);
      continue;
    }
    if (!r) {
      await broadcast(t.raw);
      // Every payment inside has a deadline of at most an hour. Past that, it cannot settle.
      if (t.age > 3900) {
        await d.query("update settlement_txs set status = 'dropped' where hash = $1", [t.hash]);
        if (t.kind === 'earn') await releaseCharge(d.query, t.payload.refs);
        if (t.kind === 'trade') await d.tx((q) => recordTrade(q, t.payload.fill, null));
        if (t.kind === 'statement') await d.query('update statements set sent_at = null, tries = tries + 1 where id = $1', [t.payload.statement]);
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
      if (sharesOpen()) for (const e of parseEventLogs({ abi: RovixSharesAbi, logs: r.logs.filter((l: any) => [hub(), ...env().shares!.older].some((h) => lower(l.address) === lower(h))), eventName: 'PaymentFailed' }) as any[]) failed.set(`vault:${e.args.agentId}:${e.args.nonce}`, e.args.reason);
      const left = await d.query("select p.id, p.account, p.nonce, p.rail, p.stock, a.chain_id_num from payments p join agents a on a.id = p.agent_id where p.id = any($1) and p.status = 'submitted'", [t.payload.payments]);
      for (const p of left) {
        const fromVault = p.rail === 'shares' || (p.rail === 'models' && p.stock), why = fromVault ? reasonFor(failed.get(`vault:${p.chain_id_num}:${BigInt(p.nonce)}`), RovixVaultAbi) : reasonFor(failed.get(`${p.account}:${p.chain_id_num}:${BigInt(p.nonce)}`));
        if (r.status !== 'success') {
          // Something in this batch took the whole of it down. Each goes alone next time, and one that fails alone is the culprit.
          if (left.length > 1 || t.payload.payments.length > 1) { await d.query("update payments set status = 'authorized', solo = true where id = $1 and status = 'submitted'", [p.id]); continue; }
          await fail(p.id, 'settlement_failed', 'Base would not take this payment. Nothing moved, and the agent is paused.');
          await d.query('update agents set held = true where id = (select agent_id from payments where id = $1)', [p.id]); continue;
        }
        await fail(p.id, why.code, why.message);
      }
    }
    if (t.kind === 'credits' && r.status !== 'success') for (const [a, s, p] of t.payload.vouchers ?? []) await d.query(`update vouchers set solo = true ${t.payload.vouchers.length === 1 ? ", rest_until = now() + interval '1 day'" : ''} where account = $1 and signer = $2 and payee = $3`, [a, s, p]);
    if (t.kind === 'trade') await d.tx((q) => recordTrade(q, t.payload.fill, r));
    if (t.kind === 'earn' && r.status !== 'success') await releaseCharge(d.query, t.payload.refs);
    if (t.kind === 'statement') await d.query(`update statements set ${r.status === 'success' ? 'tx_hash = $2' : 'sent_at = null, tries = tries + 1'} where id = $1`, r.status === 'success' ? [t.payload.statement, t.hash] : [t.payload.statement]);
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
      `select * from vouchers where due_amount > claimed_amount and signature is not null and (rest_until is null or rest_until < now()) and ($1::text is null or payee = $1)
       and (collect_requested or due_amount - claimed_amount >= case when $1::text is not null or updated_at < now() - make_interval(mins => $3) then least($2::bigint, $4::bigint) else $2::bigint end) order by solo, updated_at limit ${BATCH}`, [opts.payee ?? null, minimum, age, env().minPayment]).then((all) => (all[0]?.solo ? all.slice(0, 1) : all.filter((v) => !v.solo)));
    const items: any[] = [], from: string[][] = [];
    for (const v of rows) {
      const item = { voucher: { holder: getAddress(v.account), signer: getAddress(v.signer), payee: getAddress(v.payee), amount: v.signed_amount, fee: v.signed_fee }, amount: BigInt(v.due_amount) - BigInt(v.claimed_amount), fee: v.due_fee > v.claimed_fee ? BigInt(v.due_fee) - BigInt(v.claimed_fee) : 0n, signature: v.signature };
      try {
        await pub().call({ account: c.settlement, to: c.reserve, gas: 1_000_000n, data: encodeFunctionData({ abi: RovixReserveAbi, functionName: 'claim', args: [item.voucher, item.amount, item.fee, item.signature] }) });
        items.push(item); from.push([v.account, v.signer, v.payee]);
      } catch (e: any) { console.error('cannot collect from', v.account, 'for', v.payee, e?.shortMessage); await d.query("update vouchers set rest_until = now() + interval '20 minutes' where account = $1 and signer = $2 and payee = $3", [v.account, v.signer, v.payee]); } // Out of the way of the others.
    }
    if (!items.length) return 0;
    await send('credits', RovixSettlementAbi, 'claimCredits', [items], 150_000n + 330_000n * BigInt(items.length), { count: items.length, vouchers: from }, async () => {});
    await finishSent();
    return items.length;
  })) ?? 0;
}

/**
 * Charge agents for the AI they have used, many calls in one payment. Runs once an agent owes
 * a dollar, or anything worth its gas for an hour. Never more at once than its payment limit.
 */
export async function chargeModels(everything = false, only?: string): Promise<number> {
  return (await withLease('settle', 60, async () => {
    await finishSent();
    const d = await db(), c = await getContracts(), due = await d.query(
      `select a.* from agents a join lateral (select sum(price) as owed, min(created_at) as since from ai_calls where agent_id = a.id and source = 'agent' and charge_id is null and status = 'done' and price > 0) x on true
       where a.status = 'active' and ($2::text is null or a.account = $2) and ($2::text is not null or a.ai_rest_until is null or a.ai_rest_until < now()) and (x.owed >= 1000000 or ($1 and x.owed > 0) or (x.owed >= 10000 and x.since < now() - interval '1 hour') or x.since < now() - interval '1 day')
       and not exists (select 1 from payments where agent_id = a.id and rail = 'models' and stock is null and status in ('authorized','submitted')) order by x.since limit ${BATCH}`, [everything || !!only, only ?? null]);
    const items: { account: Address; agentId: bigint; amount: bigint; nonce: bigint }[] = [], ids: string[] = [];
    for (const a of due) {
      const made = await d.tx(async (q) => {
        const [g] = await q('select * from agents where id = $1 for update', [a.id]), have = (await balances(q, [L.ai(g.id)])).get(L.ai(g.id))!;
        const calls = await q("select id, price from ai_calls where agent_id = $1 and source = 'agent' and charge_id is null and status = 'done' and price > 0 order by created_at, id limit 5000", [g.id]);
        // The owner took this money back before it could be charged. That is their right, and our loss.
        if (!have) { await q("update ai_calls set status = 'written_off' where id = any($1)", [calls.map((x) => x.id)]); return null; }
        const most = [have, g.per_payment, g.models_daily].reduce((x: bigint, y: bigint) => (x < y ? x : y)), taken: string[] = []; let amount = 0n;
        for (const x of calls) { if (amount + x.price > most) break; amount += x.price; taken.push(x.id); }
        if (!amount) return null;
        const nonce = randomNonce(), data = encodeFunctionData({ abi: RovixAccountAbi, functionName: 'chargeModels', args: [g.chain_id_num, amount, BigInt(nonce)] });
        // Asked first, so one the contract would refuse is left for later, out of the way of the others, and nothing is recorded.
        if (!(await pub().call({ account: c.settlement, to: getAddress(g.account), data }).then(() => true, () => false))) { await q("update agents set ai_rest_until = now() + interval '1 hour' where id = $1", [g.id]); return null; }
        const id = newId('pay');
        await q(`insert into payments (id, rail, account, agent_id, signer, payee, category, amount, fee, max_fee, nonce, ref, status) values ($1,'models',$2,$3,$4,$5,'models',$6,0,0,$7,$8,'authorized')`, [id, g.account, g.id, g.signer, lower(c.revenue), amount, nonce, zeroHash]);
        await q('update ai_calls set charge_id = $1 where id = any($2)', [id, taken]);
        return { id, item: { account: getAddress(g.account), agentId: g.chain_id_num as bigint, amount, nonce: BigInt(nonce) } };
      });
      if (made) { ids.push(made.id); items.push(made.item); }
    }
    // Any left over from a run that stopped halfway go along too.
    for (const p of await d.query("select p.*, a.chain_id_num from payments p join agents a on a.id = p.agent_id where p.rail = 'models' and p.stock is null and p.status = 'authorized' and p.id <> all($1) limit 20", [ids])) { ids.push(p.id); items.push({ account: getAddress(p.account), agentId: p.chain_id_num, amount: p.amount, nonce: BigInt(p.nonce) }); }
    if (!items.length) return 0;
    await send('payments', RovixSettlementAbi, 'chargeModels', [items], 200_000n + 330_000n * BigInt(items.length), { payments: ids }, async (q) => { await q("update payments set status = 'submitted' where id = any($1) and status = 'authorized'", [ids]); });
    await finishSent();
    return items.length;
  })) ?? 0;
}

/**
 * The same for AI use that a stock pays for. The vault sells just enough, inside the same daily AI
 * limit, and the money can only go to Rovix's revenue. A sale costs more gas, so little ones wait longer.
 */
export async function chargeStocks(everything = false, only?: string): Promise<number> {
  if (!sharesOpen()) return 0;
  return (await withLease('settle', 60, async () => {
    await finishSent();
    const d = await db(), due = await d.query(
      `select a.* from agents a join lateral (select sum(price) as owed, min(created_at) as since from ai_calls where agent_id = a.id and source = 'stock' and charge_id is null and status = 'done' and price > 0) x on true
       where ($2::text is null or a.account = $2) and ($2::text is not null or a.stock_rest_until is null or a.stock_rest_until < now()) and (x.owed >= 1000000 or (($1 or $2::text is not null) and x.owed > 0) or (x.owed >= 100000 and x.since < now() - interval '1 hour') or x.since < now() - interval '1 day')
       and not exists (select 1 from payments where agent_id = a.id and rail = 'models' and stock is not null and status in ('authorized','submitted')) order by x.since limit ${VAULT_BATCH}`, [everything, only ?? null]);
    const items: any[] = [], ids: string[] = [], rest = (id: string) => d.query("update agents set stock_rest_until = now() + interval '1 hour' where id = $1", [id]);
    for (const a of due) {
      const calls = await d.query("select id, price, created_at < now() - interval '1 day' as old from ai_calls where agent_id = $1 and source = 'stock' and charge_id is null and status = 'done' and price > 0 order by created_at, id limit 5000", [a.id]);
      const o = await shareOffer(d.query, a, 1n, 0n).catch((e) => { if (e instanceof ApiError) return null; throw e; });
      // Taken out before it could be charged. The owner's right, and our loss, once it is clear nothing is coming back.
      // Where an owner keeps a line, a stock can be under it for a while and come back. That is given two weeks.
      if (o?.lined && !o.spendable && !everything) { const gone = (await d.query("select id from ai_calls where id = any($1) and created_at < now() - interval '14 days'", [calls.map((x) => x.id)])).map((x) => x.id); if (gone.length) await d.query("update ai_calls set status = 'written_off' where id = any($1)", [gone]); await rest(a.id); continue; }
      if (!o || !o.spendable) { await d.query("update ai_calls set status = 'written_off' where id = any($1)", [calls.filter((x) => x.old || everything).map((x) => x.id)]); await rest(a.id); continue; }
      const most = [o.spendable, a.per_payment, a.models_daily].reduce((x: bigint, y: bigint) => (x < y ? x : y)), taken: string[] = []; let amount = 0n;
      for (const x of calls) { if (amount + x.price > most) break; amount += x.price; taken.push(x.id); }
      if (!amount) { await rest(a.id); continue; }
      const nonce = randomNonce(), vault = await vaultOf(a.account);
      if (await tryVault(vault, 'chargeModels', [a.chain_id_num, o.token, amount, BigInt(nonce)])) { await rest(a.id); continue; }
      const id = newId('pay'), c = await getContracts();
      await d.tx(async (q) => {
        await q(`insert into payments (id, rail, account, agent_id, signer, payee, category, amount, fee, max_fee, nonce, ref, status, stock) values ($1,'models',$2,$3,$4,$5,'models',$6,0,0,$7,$8,'authorized',$9)`, [id, a.account, a.id, a.signer, lower(c.revenue), amount, nonce, zeroHash, lower(o.token)]);
        await q('update ai_calls set charge_id = $1 where id = any($2)', [id, taken]);
      });
      ids.push(id); items.push({ vault, agentId: a.chain_id_num, stock: o.token, amount, nonce: BigInt(nonce) });
    }
    // Any left over from a run that stopped halfway go along too.
    for (const p of await d.query("select p.*, a.chain_id_num from payments p join agents a on a.id = p.agent_id where p.rail = 'models' and p.stock is not null and p.status = 'authorized' and p.id <> all($1) limit $2", [ids, VAULT_BATCH - items.length])) { ids.push(p.id); items.push({ vault: await vaultOf(p.account), agentId: p.chain_id_num, stock: getAddress(p.stock), amount: p.amount, nonce: BigInt(p.nonce) }); }
    if (!items.length) return 0;
    await send('payments', RovixSharesAbi, 'chargeModels', [items], 200_000n + 1_150_000n * BigInt(items.length), { payments: ids }, async (q) => { await q("update payments set status = 'submitted' where id = any($1) and status = 'authorized'", [ids]); }, hub());
    await finishSent(); return items.length;
  })) ?? 0;
}

/**
 * Stock that is added under a line is counted into it soon after it arrives, at the price then, so
 * that it is never taken for a gain. The vault does this by itself before each payment too. Less
 * than a dollar waits for that.
 */
export async function countAdded(only?: string): Promise<number> {
  if (!linesOn()) return 0;
  const d = await db(), rows = await d.query('select * from stock_lines where $1::text is null or account = $1 order by created_at', [only ?? null]); if (!rows.length) return 0;
  const due: { vault: Address; stock: Address }[] = [];
  for (let i = 0; i < rows.length; i += 20) await Promise.all(rows.slice(i, i + 20).map(async (x) => {
    try { const vault = await vaultOf(x.account), stock = getAddress(x.stock), l = await lineOf(vault, stock); if (!l?.added) return; const price = await pub().readContract({ address: hub(), abi: RovixSharesAbi, functionName: 'priceOf', args: [stock] }); if (worth(l.added, price) >= 1_000_000n) due.push({ vault, stock }); } catch (e) { console.error('reading a line:', (e as Error).message.slice(0, 200)); }
  }));
  if (!due.length) return 0;
  return (await withLease('settle', 60, async () => {
    await finishSent(); if (await gasIsShort()) return 0; let n = 0;
    for (const x of due.slice(0, 10)) { if (!(await lineOf(x.vault, x.stock))?.added) continue; await send('count_added', RovixVaultAbi, 'countAdded', [x.stock], 250_000n, { vault: x.vault, stock: x.stock }, async () => {}, x.vault); await finishSent(); n++; }
    return n;
  })) ?? 0;
}

/** Fees taken in a stock are sold for USDC and join the rest, once there is a dollar of one. */
export async function sellStockFees(): Promise<number> {
  if (!sharesOpen()) return 0;
  return (await withLease('settle', 60, async () => {
    await finishSent(); if (await stillSending('stock_fees') || (await gasIsShort())) return 0; let n = 0;
    for (const from of [hub(), ...env().shares!.older]) for (const s of await vaultHoldings(from)) {
      if (s.value === null || s.value < 1_000_000n) continue;
      if (!(await pub().call({ account: operator().address, to: from, data: encodeFunctionData({ abi: RovixSharesAbi, functionName: 'sellFees', args: [s.token] }) }).then(() => true, () => false))) continue;
      await send('stock_fees', RovixSharesAbi, 'sellFees', [s.token], 900_000n, { stock: s.symbol }, async () => {}, from); await finishSent(); n++;
    }
    return n;
  })) ?? 0;
}

/** Receipts are sealed once an hour: the first run in an hour with any waiting does it. */
export async function sealReceipts(): Promise<number> {
  const [done] = await (await db()).query("select 1 from settlement_txs where kind = 'receipts' and created_at >= date_trunc('hour', now()) limit 1");
  return done ? 0 : anchorReceipts();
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
    await send('receipts', RovixSettlementAbi, 'commitReceipts', [root, BigInt(rows.length)], 200_000n, { batch: onChain, count: rows.length, root }, async () => {});
    await finishSent();
    return rows.length;
  })) ?? 0;
}

/** What is left for network fees is kept for payments once it runs low. Trades and statements earn us nothing, so they stop first. */
const KEEP = 300_000_000_000_000n;
const gasIsShort = async () => env().network.id === 8453 && (await pub().getBalance({ address: operator().address })) < KEEP;

/** Sends the trades that are waiting, one at a time. The desk's contract checks each again, and each is written down from its receipt. */
export async function sendTrades(): Promise<number> {
  return (await withLease('settle', 60, async () => {
    await finishSent(); const d = await db(); let n = 0;
    if (await gasIsShort()) { await d.query("update trade_fills set status = 'failed', failure = 'Rovix cannot send trades right now. You can still sell and take money out from your wallet.', failure_code = 'trading_resting' where status = 'waiting'"); return 0; }
    for (let i = 0; i < 10; i++) {
      const [f] = await d.query("select f.id, f.payload, f.created_at < now() - interval '3 minutes' as late, t.address, t.frozen from trade_fills f join trade_desks t on t.id = f.desk_id where f.status = 'waiting' order by f.created_at, f.id limit 1"); if (!f) break;
      const p = f.payload, t = { market: p.market as Address, buy: p.buy as boolean, amount: BigInt(p.amount), minOut: BigInt(p.minOut), nonce: BigInt(p.nonce), deadline: BigInt(p.deadline) };
      // One order that is still on its way must not be judged against a desk it is about to change.
      if ((await d.query("select 1 from trade_fills where status = 'sent' and desk_id = (select desk_id from trade_fills where id = $1)", [f.id])).length) break;
      const no = f.late ? { code: 'trade_expired', message: 'This took too long. Try again.' } : f.frozen ? { code: 'desk_frozen', message: 'The owner has frozen this desk.' } : await wouldRefuse(f.address, t, p.signature);
      if (no) { await d.query("update trade_fills set status = 'failed', failure = $2, failure_code = $3 where id = $1 and status = 'waiting'", [f.id, no.message, no.code]); continue; }
      const hash = await send('trade', RovixDeskAbi, 'trade', [t, p.signature], 1_500_000n, { fill: f.id }, async (q) => { await q("update trade_fills set status = 'sent' where id = $1", [f.id]); }, getAddress(f.address));
      await d.query('update trade_fills set tx_hash = $2 where id = $1', [f.id, hash]); await finishSent(); n++;
    }
    return n;
  })) ?? 0;
}

/** AI that earnings paid for, charged to them. The contract refuses anything beyond what was earned. */
export async function sendEarnings(everything = false, only?: string): Promise<number> {
  return (await withLease('settle', 60, async () => {
    await finishSent();
    if (await stillSending('earn')) return 0;
    const n = await chargeEarnings(everything || !!only, only ?? null, (to, args, refs, gas) => send('earn', RovixEarnAbi, 'charge', args, gas, { refs }, async () => {}, to));
    if (n) await finishSent();
    return n;
  })) ?? 0;
}

/** Post the daily statements of public agents beside their ERC-8004 identity, one transaction each. */
export async function sendStatements(): Promise<number> {
  return (await withLease('settle', 60, async () => {
    await finishSent(); if (await gasIsShort()) return 0;
    return postStatements(SITE, (registry, args, id) => send('statement', reputationAbi, 'giveFeedback', args, 450_000n, { statement: id }, async (q) => { await q('update statements set sent_at = now() where id = $1', [id]); }, registry));
  })) ?? 0;
}

const usdcAbi = parseAbi(['function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes signature)', 'function name() view returns (string)', 'function version() view returns (string)', 'function balanceOf(address) view returns (uint256)']);
const CHANGE_PER_DAY = 10;

/** What sits in the agent's own wallet, and what it signs to send that back. */
export async function changeOf(agent: Row) {
  const { usdc } = await getContracts(), p = pub(), get = (functionName: 'name' | 'version') => p.readContract({ address: usdc, abi: usdcAbi, functionName });
  const [amount, name, version] = await Promise.all([p.readContract({ address: usdc, abi: usdcAbi, functionName: 'balanceOf', args: [getAddress(agent.signer)] }), get('name'), get('version').catch(() => '2')]);
  return { amount, to: getAddress(agent.account), usdc: { address: usdc, name, version } };
}

/** Send an agent's change back to the account it came from. The agent signs, Rovix pays the gas, and it can go nowhere else. */
export async function returnChange(agent: Row, b: { value: string; validAfter: string; validBefore: string; nonce: Hex; signature: Hex }) {
  const { usdc } = await getContracts(), d = await db(), value = BigInt(b.value), args = [getAddress(agent.signer), getAddress(agent.account), value, BigInt(b.validAfter), BigInt(b.validBefore), b.nonce, b.signature] as const;
  if (value < CENT) throw new ApiError(400, 'below_minimum', `There has to be at least ${formatUsd(CENT)} to send back.`);
  const [{ n }] = await d.query("select count(*)::int as n from settlement_txs where kind = 'change' and payload->>'agent' = $1 and created_at > now() - interval '1 day'", [agent.id]);
  if (n >= CHANGE_PER_DAY) throw new ApiError(429, 'too_many_requests', `An agent can send its change back ${CHANGE_PER_DAY} times a day.`);
  try { await pub().call({ account: operator().address, to: usdc, gas: 300_000n, data: encodeFunctionData({ abi: usdcAbi, functionName: 'transferWithAuthorization', args }) }); } catch { throw new ApiError(400, 'change_refused', 'USDC did not accept this. The agent may hold less than that, or the signature is wrong.'); }
  for (const until = Date.now() + 25_000; Date.now() < until; await pause(env().network.id === 31337 ? 60 : 600)) {
    const hash = await withLease('settle', 60, async () => { await finishSent(); if (await gasIsShort()) throw new ApiError(503, 'network_busy', 'Rovix cannot send this right now. Your money is where it was.'); const h = await send('change', usdcAbi, 'transferWithAuthorization', [...args], 200_000n, { agent: agent.id }, async () => {}, usdc); await finishSent(); return h; });
    if (!hash) continue;
    const r = await pub().getTransactionReceipt({ hash }).catch(() => null);
    if (r && r.status !== 'success') throw new ApiError(400, 'change_refused', 'USDC refused the transfer. The money is where it was.');
    return { returned: value, status: r ? 'settled' : 'submitted', txHash: hash };
  }
  throw new ApiError(503, 'network_busy', 'Other payments are going first. Try again in a minute.');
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
