import { decodeEventLog, encodeEventTopics, numberToHex, pad, parseAbi, type Address, type Hex } from 'viem';
import { RovixAccountAbi, RovixEarnAbi, RovixProtocolAbi, RovixReserveAbi, RovixRevenueAbi, RovixSharesV2Abi as RovixSharesAbi } from '@contracts/abi';
import { db, newId, withLease, type Query } from './db';
import { env } from './env';
import { ApiError } from './errors';
import { getContracts, lower, protocolAddress, pub, type Contracts } from './chain';
import { L, LedgerError, balance, balances, post } from './ledger';
import { issueReceipt } from './receipts';
import { raise } from './watch';

/**
 * Follows the chain and mirrors it into the ledger. The chain is the authority: owners
 * change limits and move money there, and this turns each event into ledger entries
 * exactly once. The cursor and the entries commit together.
 */
const erc20 = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 value)']);
const TRANSFER = encodeEventTopics({ abi: erc20, eventName: 'Transfer' })[0] as Hex;

interface RawLog { address: Address; topics: [Hex, ...Hex[]]; data: Hex; blockNumber: Hex; logIndex: Hex; transactionHash: Hex; removed?: boolean }
interface Ev { name: string; args: any; address: Address; block: bigint; index: number; tx: Hex; source: 'protocol' | 'account' | 'reserve' | 'revenue' | 'usdc' | 'earn' | 'shares'; raw: RawLog }

const topic = (a: string) => pad(a as Hex, { size: 32 });
const chunk = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/**
 * Where events are read from. Event queries are what endpoints limit hardest: some cap the
 * blocks per query at 10, and Base's own public one refuses them entirely. So there is a
 * list, ours first. A source that refuses is passed over, one that asks for less gets less.
 */
interface Source { url: string; range: number; restUntil: number }
const memory = new Map<string, Source>();
const NARROW = 1000, TOO_WIDE = /range|limited to|block limit|too many blocks|exceed/i, NOT_WIDTH = /429|rate limit|request limit|too many requests|beyond current head|archive|token/i;

function sources(): Source[] {
  const { network, rpcUrl, logRange } = env(), own: [string, number][] = rpcUrl !== network.rpcUrl || !network.logUrls.length ? [[rpcUrl, logRange]] : [];
  return [...own, ...network.logUrls].map(([url, range]) => { if (!memory.has(url)) memory.set(url, { url, range, restUntil: 0 }); return memory.get(url)!; });
}

class Refused extends Error {}

/** Asks for the logs and the endpoint's own newest block in one request, so one that lags behind cannot pass off "not seen yet" as "nothing happened". */
async function logs(from: Source, start: bigint, to: bigint, address: Address | Address[], topics: (Hex | Hex[] | null)[] = []): Promise<RawLog[]> {
  const ask = [{ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }, { jsonrpc: '2.0', id: 2, method: 'eth_getLogs', params: [{ fromBlock: numberToHex(start), toBlock: numberToHex(to), address, topics }] }];
  const res = await fetch(from.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ask), signal: AbortSignal.timeout(12_000), cache: 'no-store' }), body = await res.json().catch(() => null);
  const part = (id: number) => (Array.isArray(body) ? body.find((x) => x?.id === id) : body);
  const head = part(1), out = part(2);
  if (!Array.isArray(out?.result) || !head?.result) throw new Refused(`${res.status} ${out?.error?.message ?? head?.error?.message ?? 'no answer'}`);
  if (BigInt(head.result) < to) throw new Refused('beyond current head');
  return (out.result as RawLog[]).filter((l) => !l.removed);
}

/** Every event has to appear in its transaction's receipt, read through our own endpoint. Whoever supplied the log cannot make one up. */
async function confirm(events: Ev[]) {
  await Promise.all([...new Set(events.map((e) => e.tx))].map(async (hash) => {
    const r = await pub().getTransactionReceipt({ hash });
    for (const { raw, block, index } of events.filter((e) => e.tx === hash)) {
      const l = r.logs.find((x) => x.logIndex === index);
      if (r.status !== 'success' || !l || r.blockNumber !== block || lower(l.address) !== lower(raw.address) || l.data !== raw.data || l.topics.join() !== raw.topics.join()) throw new Refused(`log ${index} is not in the receipt of ${hash}`);
    }
  }));
}

/** Read one stretch of blocks from the first source that can. Returns where it stopped. */
type Reader = (s: Source, from: bigint, to: bigint) => Promise<Ev[]>;
async function collectNext(c: Contracts, protocol: Address, from: bigint, head: bigint, read: Reader = (s, a, b) => collect(c, protocol, s, a, b)): Promise<{ events: Ev[]; to: bigint }> {
  const all = sources(), why: string[] = [];
  for (let round = 0; round < 2; round++) {
    // Rested sources first, and ones that take a useful stretch at a time before ones that crawl.
    const gap = Number(head - from) + 1, slow = (s: Source) => (s.range < NARROW && s.range < gap ? 1 : 0), resting = (s: Source) => (s.restUntil > Date.now() ? 1 : 0);
    for (const s of [...all].sort((a, b) => resting(a) - resting(b) || slow(a) - slow(b))) {
      for (;;) {
        const end = from + BigInt(s.range) - 1n, to = end < head ? end : head;
        try { const events = await read(s, from, to); await confirm(events); return { events, to }; } catch (e) {
          const text = (e as Error)?.message ?? String(e); why.push(`${new URL(s.url).host}: ${text.slice(0, 120)}`);
          if (e instanceof Refused && TOO_WIDE.test(text) && !NOT_WIDTH.test(text) && s.range > 10) { s.range = Math.max(10, Math.floor(s.range / 4)); if (s.range >= NARROW || all.length === 1 || round) continue; }
          else s.restUntil = Date.now() + 20_000;
          break;
        }
      }
    }
    await new Promise((ok) => setTimeout(ok, 800));
  }
  console.error('no endpoint would supply events:', why.join(' | '));
  throw new ApiError(503, 'network_busy', 'The Base network connection is busy. Your money is not affected, and this page will catch up by itself.');
}

/** USDC that left these addresses, for a stretch of blocks. Checked the same way as everything else. */
export async function sentBy(from: bigint, head: bigint, who: Address[]) {
  const c = await getContracts();
  return collectNext(c, protocolAddress(), from, head, async (s, a, b) => { const out: Ev[] = []; for (const some of chunk(who, 200)) for (const l of await logs(s, a, b, c.usdc, [TRANSFER, some.map(topic)])) { const e = decode(erc20, l, 'usdc'); if (e) out.push(e); } return out; });
}

/** Can events be read right now? Part of the health check, because everything else can look fine while this fails. */
export async function eventsReadable(): Promise<boolean> {
  try { const head = (await pub().getBlockNumber({ cacheTime: 0 })) - BigInt(env().confirmations); await collectNext(await getContracts(), protocolAddress(), head > 5n ? head - 5n : 0n, head); return true; } catch { return false; }
}

function decode(abi: any, l: RawLog, source: Ev['source']): Ev | null {
  try {
    const { eventName, args } = decodeEventLog({ abi, data: l.data, topics: l.topics }) as any;
    return { name: eventName, args, address: lower(l.address), block: BigInt(l.blockNumber), index: Number(BigInt(l.logIndex)), tx: l.transactionHash, source, raw: l };
  } catch { return null; }
}

export interface SyncResult { head: bigint; synced: bigint; behind: bigint; touched: string[] }

/** Bring the ledger up to the confirmed head, or as far as `maxChunks` allows. */
export async function sync(maxChunks = 25): Promise<SyncResult> {
  const c = await getContracts(), d = await db(), protocol = protocolAddress();
  const cursorKey = `cursor:${lower(protocol)}`;
  const head = (await pub().getBlockNumber({ cacheTime: 0 })) - BigInt(env().confirmations);
  const touched = new Set<string>();
  const cursor = async () => (await d.query('select value from chain_state where key = $1', [cursorKey]))[0]?.value as bigint | undefined;

  const done = await withLease('sync', 90, async () => {
    let at = (await cursor()) ?? c.deployedAt - 1n;
    const stop = Date.now() + 40_000; // The host ends a request at 60 seconds. What is left is picked up next time.
    for (let i = 0; i < maxChunks && at < head && Date.now() < stop; i++) {
      const { events, to } = await collectNext(c, protocol, at + 1n, head);
      for (const piece of pieces(events, to)) {
        // The usual way is all at once. If something in it cannot be written down, it is gone through one by one, and only the account it belongs to is stopped.
        await record(piece.events, events, piece.upto, false).catch((e) => { if (!unwritable(e)) throw e; console.error('an event could not be recorded, going one by one:', e.message); return record(piece.events, events, piece.upto, true); });
        at = piece.upto; if (Date.now() > stop) break;
      }
    }
    return at;
  });
  async function record(some: Ev[], events: Ev[], upto: bigint, careful: boolean) {
      await d.tx(async (q) => {
        for (const e of some) {
          const fresh = await q('insert into chain_events (tx_hash, log_index, block, address, name, args) values ($1,$2,$3,$4,$5,$6) on conflict do nothing returning 1',
            [e.tx, e.index, e.block, e.address, e.name, JSON.stringify(e.args ?? {}, (_, v) => (typeof v === 'bigint' ? v.toString() : v))]);
          if (!fresh.length) continue;
          if (!careful) { await apply(q, e, events, c, touched); continue; }
          await q('savepoint one');
          try { await apply(q, e, events, c, touched); await q('release savepoint one'); } catch (x: any) { if (!unwritable(x)) throw x; await q('rollback to savepoint one'); await stopAccount(q, e, x); }
        }
        await q('insert into chain_state (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value', [cursorKey, upto]);
      });
  }
  const synced = done ?? (await cursor()) ?? c.deployedAt - 1n;
  return { head, synced, behind: head > synced ? head - synced : 0n, touched: [...touched] };
}

/** Broken by what the event says, not by a lost connection or a busy database. */
const unwritable = (e: any) => /^2[23]/.test(String(e?.code ?? '')) || e instanceof LedgerError || e instanceof TypeError || e instanceof RangeError;
export const HOLD = 'The ledger and the chain do not match. This is being checked.';
async function stopAccount(q: Query, e: Ev, why: Error) {
  const who = e.source === 'account' ? e.address : lower(e.args.holder ?? e.args.to ?? e.args.account ?? '0x');
  console.error('NEEDS A LOOK: could not record', e.name, 'in', e.tx, 'for', who, why.message);
  await raise(q, 'not_recorded', `${e.name} in ${e.tx}`);
  if (e.source !== 'revenue') await q("update accounts set hold = coalesce(hold, $2) where address = $1 or ($3::text is not null and owner = $3)", [who, HOLD, e.source === 'earn' ? lower(e.args.owner) : null]);
}
/** A few hundred events at a time, cut between blocks, so a flood of them is worked through instead of never fitting in one go. */
function pieces(events: Ev[], to: bigint): { events: Ev[]; upto: bigint }[] {
  const out: { events: Ev[]; upto: bigint }[] = []; let now: Ev[] = [];
  events.forEach((e, i) => { now.push(e); const next = events[i + 1]; if (next && ((now.length >= 300 && next.block > e.block) || now.length >= 1500)) { out.push({ events: now, upto: next.block > e.block ? e.block : e.block - 1n }); now = []; } });
  out.push({ events: now, upto: to }); return out;
}

/** Sync until `block` is included. Used right after an owner's transaction. */
export async function syncTo(block: bigint, timeoutMs = 20_000): Promise<SyncResult> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const r = await sync();
    if (r.synced >= block || Date.now() > until) return r;
    await new Promise((ok) => setTimeout(ok, env().network.id === 31337 ? 60 : 700));
  }
}

/** Two queries in the usual case. Two more only when someone has just opened an account. */
async function collect(c: Contracts, protocol: Address, src: Source, from: bigint, to: bigint): Promise<Ev[]> {
  const known = (await (await db()).query('select address from accounts')).map((r) => r.address as Address);
  const source = new Map<string, [any, Ev['source']]>([[lower(protocol), [RovixProtocolAbi, 'protocol']], [lower(c.reserve), [RovixReserveAbi, 'reserve']], [lower(c.revenue), [RovixRevenueAbi, 'revenue']]]);
  const earn = env().earn; if (earn) source.set(lower(earn.address), [RovixEarnAbi, 'earn']);
  const shares = env().shares; if (shares) for (const a of [shares.address, ...shares.older]) source.set(lower(a), [RovixSharesAbi, 'shares']);
  const out: Ev[] = [];
  const add = (ls: RawLog[]) => { for (const l of ls) { const [abi, kind] = source.get(lower(l.address)) ?? [RovixAccountAbi, 'account' as const], e = decode(abi, l, kind); if (e) out.push(e); } };
  const deposits = async (accounts: Address[]) => { for (const l of await logs(src, from, to, c.usdc, [TRANSFER, null, accounts.map(topic)])) { const e = decode(erc20, l, 'usdc'); if (e) out.push(e); } };

  const [first, ...rest] = chunk(known, 200);
  await Promise.all([logs(src, from, to, [...source.keys()].concat(first ?? []) as Address[]).then(add), ...(first ? [deposits(first)] : [])]);
  for (const some of rest) await Promise.all([logs(src, from, to, some).then(add), deposits(some)]);
  const fresh = [...new Set(out.filter((e) => e.name === 'AccountCreated').map((e) => lower(e.args.account)))].filter((a) => !known.includes(a));
  for (const some of chunk(fresh, 200)) await Promise.all([logs(src, from, to, some).then(add), deposits(some)]);
  return out.sort((a, b) => (a.block === b.block ? a.index - b.index : a.block < b.block ? -1 : 1));
}

const agentRow = async (q: Query, account: string, id: bigint) => (await q('select * from agents where account = $1 and chain_id_num = $2 for update', [account, id]))[0];

/** Take money an agent no longer has: reserved first when settling, free money first otherwise. */
async function takeFromAgent(q: Query, agentId: string, amount: bigint, first: 'held' | 'agent' | 'ai'): Promise<[string, bigint][]> {
  const a = L.agent(agentId), h = L.held(agentId), i = L.ai(agentId), b = await balances(q, [a, h, i]);
  const order = first === 'held' ? [h, a, i] : first === 'ai' ? [i, a, h] : [a, h, i], out: [string, bigint][] = [];
  for (const id of order) { const v = amount < b.get(id)! ? amount : b.get(id)!; out.push([id, v]); amount -= v; }
  if (amount > 0n) out[0][1] += amount; // Cannot happen unless the books are wrong, and then the database refuses it.
  return out;
}

async function apply(q: Query, e: Ev, all: Ev[], c: Contracts, touched: Set<string>) {
  const { args: a, tx } = e;
  const known = async (address: string) => (await q('select developer_id, hold from accounts where address = $1', [address]))[0];

  if (e.source === 'protocol') {
    if (e.name !== 'AccountCreated') return;
    const owner = lower(a.owner), account = lower(a.account);
    await q('insert into developers (id, wallet) values ($1, $2) on conflict (wallet) do nothing', [newId('dev'), owner]);
    const [dev] = await q('select id from developers where wallet = $1', [owner]);
    // One account per developer here. Any further ones stay fully usable on chain.
    await q('insert into accounts (address, developer_id, owner, opened_block, opened_tx) values ($1,$2,$3,$4,$5) on conflict do nothing', [account, dev.id, owner, e.block, tx]);
    touched.add(account);
    return;
  }

  if (e.source === 'usdc') {
    const from = lower(a.from), account = lower(a.to);
    if (!(await known(account))) return;
    // Money coming back from the reserve is recorded by the redemption itself. A seller paid into its own account gets it from there too, and that is new money.
    if (from === lower(c.reserve) && all.some((x) => x.name === 'Redeemed' && x.tx === tx && x.index > e.index && lower(x.args.holder) === account && BigInt(x.args.amount) - BigInt(x.args.fee) === a.value)) return;
    // USDC a stock was just sold for goes straight out again to the payee. Only what is left over, if anything, was added.
    const sales = all.filter((x) => x.name === 'StockSpent' && x.tx === tx && x.address === account && x.index > e.index), sale = sales.sort((x, y) => x.index - y.index)[0];
    const paid = sale && sale.args.usdc === a.value ? all.find((x) => x.name === 'PaymentSettled' && x.tx === tx && x.address === account && x.args.nonce === sale.args.nonce && x.args.agentId === sale.args.agentId) : undefined;
    const added: bigint = paid ? BigInt(a.value) - BigInt(paid.args.amount) - BigInt(paid.args.fee) : a.value;
    if (added > 0n) await post(q, { type: 'deposit', account, txHash: tx, memo: from, moves: [[L.vault(account), L.free(account), added]] });
    touched.add(account);
    return;
  }

  if (e.source === 'earn') {
    const owner = lower(a.owner), [acct] = await q('select address from accounts where owner = $1', [owner]);
    const upsert = (deposited: bigint | null, ai: boolean | null) => q('insert into earn_positions (owner, deposited, ai) values ($1, greatest(coalesce($2::bigint, 0), 0), coalesce($3::boolean, true)) on conflict (owner) do update set deposited = greatest(earn_positions.deposited + coalesce($2::bigint, 0), 0), ai = coalesce($3::boolean, earn_positions.ai), updated_at = now()', [owner, deposited, ai]);
    if (e.name === 'Deposited') await upsert(a.amount, null);
    if (e.name === 'Withdrawn') await upsert(-BigInt(a.amount), null);
    if (e.name === 'SharesTaken') await q('update earn_positions set deposited = 0, updated_at = now() where owner = $1', [owner]);
    if (e.name === 'AiSet') await upsert(null, a.allowed);
    if (e.name === 'EarningsCharged') {
      await q('update ai_calls set settled_tx = $2 where charge_ref = $1', [a.ref, tx]);
      await post(q, { type: 'ai_charge', account: acct?.address ?? null, txHash: tx, memo: 'earnings', moves: [[L.revenue, L.incomeModels, a.amount]] });
    }
    if (acct) touched.add(acct.address);
    return;
  }

  if (e.source === 'revenue') {
    if (e.name !== 'Deducted' && e.name !== 'ShareSent') return;
    // Anyone can send USDC to that contract. What is taken out beyond our own fees came from there.
    const have = await balance(q, L.revenue), found: [string, string, bigint] = [L.revenue, L.incomeOther, BigInt(a.amount) > have ? BigInt(a.amount) - have : 0n];
    if (e.name === 'Deducted') await post(q, { type: 'revenue_deduction', txHash: tx, memo: a.reason, moves: [found, [L.deductions, L.revenue, a.amount]] });
    else await post(q, { type: 'revenue_share', txHash: tx, memo: lower(a.to), moves: [found, [L.shares, L.revenue, a.amount]] });
    return;
  }

  if (e.source === 'reserve') {
    const account = lower(a.holder);
    if (!(await known(account))) return;
    touched.add(account);
    const signer = a.signer && lower(a.signer);
    const agentId = signer ? (await q('select id from agents where account = $1 and signer = $2', [account, signer]))[0]?.id : null;
    switch (e.name) {
      case 'Issued':
        await post(q, { type: 'credit_issue', account, txHash: tx, moves: [[L.free(account), L.vault(account), a.amount], [L.reserve, L.credits(account), a.amount]] });
        return;
      case 'Redeemed':
        await post(q, { type: 'credit_redemption', account, txHash: tx, moves: [
          [L.credits(account), L.reserve, a.amount], [L.vault(account), L.free(account), BigInt(a.amount) - BigInt(a.fee)], [L.revenue, L.incomeRedemptions, a.fee]] });
        return;
      case 'Allocated':
        await post(q, { type: 'credit_allocation', account, agentId, txHash: tx, moves: [[L.credits(account), L.agentCredits(account, signer), a.amount]] });
        return;
      case 'ReleaseRequested':
        await q('insert into credit_releases (account, signer, amount, release_at) values ($1,$2,$3,to_timestamp($4)) on conflict (account, signer) do update set amount = excluded.amount, release_at = excluded.release_at',
          [account, signer, a.amount, Number(a.releaseAt)]);
        await q('update vouchers set collect_requested = true where account = $1 and signer = $2', [account, signer]);
        return;
      case 'Released': {
        const have = await balance(q, L.agentCredits(account, signer)), short = a.amount > have ? BigInt(a.amount) - have : 0n;
        await q('delete from credit_releases where account = $1 and signer = $2', [account, signer]);
        await post(q, { type: 'credit_release', account, agentId, txHash: tx, moves: [[L.agentCredits(account, signer), L.credits(account), BigInt(a.amount) - short], [L.shortfall(account), L.credits(account), short]] });
        if (short) await q('update accounts set hold = $2 where address = $1', [account, 'Credits were released before a provider collected them.']);
        return;
      }
      case 'CreditsClaimed': {
        const payee = lower(a.payee);
        await post(q, { type: 'provider_settlement', account, agentId, txHash: tx, memo: payee, moves: [
          [L.owed(payee), L.reserve, a.amount], [L.accrued, L.reserve, a.fee], [L.revenue, L.incomePayments, a.fee]] });
        await q('update vouchers set claimed_amount = claimed_amount + $4, claimed_fee = claimed_fee + $5, collect_requested = false, updated_at = now() where account = $1 and signer = $2 and payee = $3', [account, signer, payee, a.amount, a.fee]);
        await settleAccepted(q, account, signer, payee, tx);
        return;
      }
    }
    return;
  }

  if (e.source === 'shares') {
    if (e.name === 'FeesSold') { if (BigInt(a.usdcOut) > 0n) await post(q, { type: 'stock_fees', txHash: tx, memo: lower(a.stock), moves: [[L.revenue, L.incomePayments, a.usdcOut]] }); return; }
    if (e.name === 'LineSet') { if (BigInt(a.keep) > 0n) await q('insert into stock_lines (account, stock) values ($1,$2) on conflict do nothing', [lower(a.account), lower(a.stock)]); else await q('delete from stock_lines where account = $1 and stock = $2', [lower(a.account), lower(a.stock)]); return; }
    if (!['Paid', 'ModelsPaid'].includes(e.name)) return;
    const account = lower(a.account); if (!(await known(account))) return; touched.add(account);
    const ag = await agentRow(q, account, a.agentId);
    if (e.name === 'ModelsPaid') {
      const [p] = await q("select * from payments where agent_id = $1 and nonce = $2 and rail = 'models' for update", [ag.id, a.nonce.toString()]);
      if (p) await q("update payments set status = 'settled', tx_hash = $2, settled_at = now(), stock_spent = $3, failure = null, failure_code = null where id = $1", [p.id, tx, a.units]);
      await post(q, { type: 'ai_charge', account, agentId: ag.id, paymentId: p?.id, txHash: tx, memo: 'stock', moves: [[L.revenue, L.incomeModels, a.amount]] });
      return;
    }
    const s = a.paid; let [p] = await q('select * from payments where agent_id = $1 and nonce = $2 for update', [ag.id, s.nonce.toString()]);
    // An agent can sign two payments with one number. The one we were told of is only paid if it is this one.
    if (p && (p.rail !== 'shares' || p.payee !== lower(a.payee) || p.amount !== BigInt(s.amount) || p.ref.toLowerCase() !== s.ref.toLowerCase() || p.stock !== lower(s.stock) || p.in_stock !== s.inStock)) {
      if (p.rail === 'account' && ['authorized', 'submitted'].includes(p.status)) await releaseHold(q, ag.id, account, p.id, p.amount + p.fee);
      await q("update payments set status = 'failed', nonce = null, failure_code = 'nonce_used_elsewhere', failure = 'The agent used the same number for a different payment, and that one settled.' where id = $1", [p.id]); p = undefined as any;
    }
    let paymentId = p?.id as string | undefined;
    if (p) await q("update payments set status = 'settled', fee = $2, tx_hash = $3, stock_spent = $4, settled_at = now(), failure = null, failure_code = null where id = $1", [p.id, s.fee, tx, s.units]);
    else {
      paymentId = newId('pay');
      await q(`insert into payments (id, rail, account, agent_id, signer, payee, amount, fee, max_fee, nonce, ref, status, direct, tx_hash, settled_at, stock, stock_spent, in_stock)
               values ($1,'shares',$2,$3,$4,$5,$6,$7,$7,$8,$9,'settled',true,$10,now(),$11,$12,$13)`, [paymentId, account, ag.id, ag.signer, lower(a.payee), s.amount, s.fee, s.nonce.toString(), s.ref, tx, lower(s.stock), s.units, s.inStock]);
    }
    // None of the account's USDC moved. A fee taken in USDC is ours to record now, one taken in the stock once it is sold.
    if (!s.inStock) await post(q, { type: 'payment', account, agentId: ag.id, paymentId, txHash: tx, memo: lower(a.payee), moves: [[L.revenue, L.incomePayments, s.fee]] });
    if (p?.request_id) await q("update payment_requests set status = 'paid', payment_id = $2 where id = $1", [p.request_id, p.id]);
    await issueReceipt(q, paymentId!);
    return;
  }

  // Everything below comes from an account contract.
  const account = e.address;
  if (!(await known(account))) return;
  touched.add(account);
  switch (e.name) {
    case 'OwnershipTransferred': {
      if (lower(a.previousOwner) === '0x0000000000000000000000000000000000000000') return;
      const wallet = lower(a.newOwner);
      await q('update accounts set owner = $2 where address = $1', [account, wallet]);
      const [taken] = await q('select 1 from developers where wallet = $1', [wallet]);
      const [{ developer_id }] = await q('select developer_id from accounts where address = $1', [account]);
      if (taken) await q("update accounts set hold = 'The new owner already has a Rovix account. Contact support to join them.' where address = $1", [account]);
      else await q('update developers set wallet = $2 where id = $1', [developer_id, wallet]);
      // The previous owner's sessions and keys end with their ownership.
      await q('delete from sessions where developer_id = $1', [developer_id]);
      await q('update api_keys set revoked_at = now() where developer_id = $1 and revoked_at is null', [developer_id]);
      await q('update oauth_grants set revoked_at = now() where developer_id = $1 and revoked_at is null', [developer_id]);
      await q('update agent_keys set revoked_at = now() where revoked_at is null and agent_id in (select id from agents where account = $1)', [account]);
      return;
    }
    case 'FrozenSet': await q('update accounts set frozen = $2 where address = $1', [account, a.frozen]); return;
    case 'AgentCreated':
      await q('insert into agents (id, account, chain_id_num, signer, name) values ($1,$2,$3,$4,$5)', [newId('agt'), account, a.agentId, lower(a.signer), `Agent ${a.agentId}`]);
      return;
    case 'AgentSignerChanged':
      await q('update agents set signer = $3 where account = $1 and chain_id_num = $2', [account, a.agentId, lower(a.newSigner)]);
      // Whoever held the old key could have made an AI key with it, so that ends too.
      await q('update agent_keys set revoked_at = now() where revoked_at is null and agent_id = (select id from agents where account = $1 and chain_id_num = $2)', [account, a.agentId]);
      return;
    case 'AgentStatusChanged':
      await q('update agents set status = $3, held = case when $3 = \'active\' then false else held end where account = $1 and chain_id_num = $2', [account, a.agentId, ['', 'active', 'suspended', 'disabled'][Number(a.status)]]);
      return;
    case 'LimitsChanged':
      await q('update agents set per_payment = $3, daily = $4, monthly = $5, approved_only = $6, models = $7::bigint > 0, models_daily = $7 where account = $1 and chain_id_num = $2', [account, a.agentId, cap(a.perPayment), cap(a.daily), cap(a.monthly), a.approvedPayeesOnly, cap(a.modelsDaily)]);
      return;
    case 'PayeeChanged': {
      const ag = await agentRow(q, account, a.agentId);
      if (a.approved) await q('insert into agent_payees (agent_id, address) values ($1,$2) on conflict do nothing', [ag.id, lower(a.payee)]);
      else await q('delete from agent_payees where agent_id = $1 and address = $2', [ag.id, lower(a.payee)]);
      return;
    }
    case 'AllocationChanged': {
      const ag = await agentRow(q, account, a.agentId);
      if (a.current > a.previous) await post(q, { type: 'allocation', account, agentId: ag.id, txHash: tx, moves: [[L.free(account), L.agent(ag.id), BigInt(a.current) - BigInt(a.previous)]] });
      else {
        const parts = await takeFromAgent(q, ag.id, BigInt(a.previous) - BigInt(a.current), 'agent');
        await post(q, { type: 'allocation', account, agentId: ag.id, txHash: tx, moves: parts.map(([from, v]) => [from, L.free(account), v]) });
      }
      return;
    }
    case 'Withdrawn': await post(q, { type: 'withdrawal', account, txHash: tx, memo: lower(a.to), moves: [[L.free(account), L.vault(account), a.amount]] }); return;
    case 'PaymentSettled': {
      const ag = await agentRow(q, account, a.agentId), total: bigint = BigInt(a.amount) + BigInt(a.fee);
      const sold = all.find((x) => x.name === 'StockSpent' && x.tx === tx && x.address === account && x.args.nonce === a.nonce && x.args.agentId === a.agentId);
      let [p] = await q('select * from payments where agent_id = $1 and nonce = $2 for update', [ag.id, a.nonce.toString()]);
      // An agent can sign two payments with one number, and only one can settle. The one we were told of is only paid if it is this one.
      if (p && (p.payee !== lower(a.payee) || p.amount !== BigInt(a.amount) || p.ref.toLowerCase() !== a.ref.toLowerCase() || (p.rail === 'stock') !== !!sold || p.rail === 'shares')) {
        if (p.rail === 'account' && ['authorized', 'submitted'].includes(p.status)) await releaseHold(q, ag.id, account, p.id, p.amount + p.fee);
        await q("update payments set status = 'failed', nonce = null, failure_code = 'nonce_used_elsewhere', failure = 'The agent used the same number for a different payment, and that one settled.' where id = $1", [p.id]);
        p = undefined as any;
      }
      const inFlight = p && (p.status === 'authorized' || p.status === 'submitted');
      let paymentId = p?.id as string | undefined;
      if (p) await q("update payments set status = 'settled', fee = $2, tx_hash = $3, settled_at = now(), failure = null, failure_code = null where id = $1", [p.id, a.fee, tx]);
      else {
        // Submitted straight to the contract, without Rovix. Still recorded in full.
        paymentId = newId('pay');
        await q(`insert into payments (id, rail, account, agent_id, signer, payee, amount, fee, max_fee, nonce, ref, status, direct, tx_hash, settled_at)
                 values ($1,$11,$2,$3,$4,$5,$6,$7,$7,$8,$9,'settled',true,$10,now())`, [paymentId, account, ag.id, ag.signer, lower(a.payee), a.amount, a.fee, a.nonce.toString(), a.ref, tx, sold ? 'stock' : 'account']);
      }
      if (sold) await q('update payments set stock = $2, stock_spent = $3 where id = $1', [paymentId, lower(sold.args.stock), sold.args.spent]);
      // A stock paid for it, so none of the account's USDC moved. Only the fee is ours to record.
      if (sold) await post(q, { type: 'payment', account, agentId: ag.id, paymentId, txHash: tx, memo: lower(a.payee), moves: [[L.revenue, L.incomePayments, a.fee]] });
      const parts = sold ? [] : await takeFromAgent(q, ag.id, total, inFlight ? 'held' : 'agent');
      if (!sold) await post(q, { type: 'payment', account, agentId: ag.id, paymentId, txHash: tx, memo: lower(a.payee), moves: [
        ...parts.map(([from, v]) => [from, L.vault(account), v] as [string, string, bigint]), [L.revenue, L.incomePayments, a.fee]] });
      // The fee that was held can be more than the fee that was charged.
      if (!sold && inFlight && p.fee > a.fee) await releaseHold(q, ag.id, account, p.id, BigInt(p.fee) - BigInt(a.fee));
      if (p?.request_id) await q("update payment_requests set status = 'paid', payment_id = $2 where id = $1", [p.request_id, p.id]);
      await issueReceipt(q, paymentId!);
      return;
    }
    case 'ModelsCharged': {
      const ag = await agentRow(q, account, a.agentId), [p] = await q('select * from payments where agent_id = $1 and nonce = $2 for update', [ag.id, a.nonce.toString()]);
      if (p) await q("update payments set status = 'settled', tx_hash = $2, settled_at = now(), failure = null, failure_code = null where id = $1", [p.id, tx]);
      const parts = await takeFromAgent(q, ag.id, a.amount, 'ai');
      await post(q, { type: 'ai_charge', account, agentId: ag.id, paymentId: p?.id, txHash: tx, moves: [...parts.map(([from, v]) => [from, L.vault(account), v] as [string, string, bigint]), [L.revenue, L.incomeModels, a.amount]] });
      return;
    }
    default: return;
  }
}

const INT8_MAX = 9_000_000_000_000_000_000n;
const cap = (v: bigint) => (v > INT8_MAX ? INT8_MAX : v);

/** Give reserved money back to the agent. Never more than is still reserved. */
export async function releaseHold(q: Query, agentId: string, account: string, paymentId: string, amount: bigint) {
  const held = await balance(q, L.held(agentId));
  await post(q, { type: 'release', account, agentId, paymentId, moves: [[L.held(agentId), L.agent(agentId), amount < held ? amount : held]] });
}

/** Mark credit payments as settled, oldest first, up to what has now been collected. */
async function settleAccepted(q: Query, account: string, signer: string, payee: string, tx: string) {
  const [v] = await q('select claimed_amount from vouchers where account = $1 and signer = $2 and payee = $3', [account, signer, payee]);
  if (!v) return;
  await q(`update payments p set status = 'settled', tx_hash = $5, settled_at = now() from (
      select id, sum(amount - refunded) over (order by created_at, id) as running from payments
      where rail = 'credits' and account = $1 and signer = $2 and payee = $3 and status in ('accepted','settled')
    ) t where t.id = p.id and t.running <= $4 and p.status = 'accepted'`, [account, signer, payee, v.claimed_amount, tx]);
}
