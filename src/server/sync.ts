import { decodeEventLog, encodeEventTopics, numberToHex, pad, parseAbi, type Address, type Hex } from 'viem';
import { RovixAccountAbi, RovixConverterAbi, RovixProtocolAbi, RovixReserveAbi, RovixRevenueAbi } from '@contracts/abi';
import { db, newId, withLease, type Query } from './db';
import { env } from './env';
import { getContracts, lower, protocolAddress, pub, publicReader, type Contracts } from './chain';
import { L, balance, balances, post } from './ledger';
import { issueReceipt } from './receipts';

/**
 * Follows the chain and mirrors it into the ledger. The chain is the authority: owners
 * change limits and move money there, and this turns each event into ledger entries
 * exactly once. The cursor and the entries commit together.
 */
const erc20 = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 value)']);
const TRANSFER = encodeEventTopics({ abi: erc20, eventName: 'Transfer' })[0] as Hex;

interface RawLog { address: Address; topics: [Hex, ...Hex[]]; data: Hex; blockNumber: Hex; logIndex: Hex; transactionHash: Hex; removed?: boolean }
interface Ev { name: string; args: any; address: Address; block: bigint; index: number; tx: Hex; source: 'protocol' | 'account' | 'reserve' | 'revenue' | 'converter' | 'usdc' }

const topic = (a: string) => pad(a as Hex, { size: 32 });
const chunk = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/**
 * Providers cap how many blocks one log query may cover: 2,000 on Base's public
 * endpoint, as few as 10 on some free plans. When ours refuses, read logs from the
 * public endpoint instead, and failing that ask for less.
 */
const reader = { range: 0, publicLogs: false };
const TOO_WIDE = /range|limited to|block limit|too many blocks|exceed/i, BUSY = /429|rate limit|too many requests/i;

async function logs(from: bigint, to: bigint, address: Address | Address[], topics: (Hex | Hex[] | null)[] = []): Promise<RawLog[]> {
  const client = reader.publicLogs ? publicReader() : pub();
  const out = (await client.request({ method: 'eth_getLogs', params: [{ fromBlock: numberToHex(from), toBlock: numberToHex(to), address, topics }] } as any)) as RawLog[];
  return out.filter((l) => !l.removed);
}

/** Read one stretch of blocks, adapting to the provider. Returns where it stopped. */
async function collectNext(c: Contracts, protocol: Address, from: bigint, head: bigint): Promise<{ events: Ev[]; to: bigint }> {
  reader.range ||= env().logRange;
  for (;;) {
    const to = from + BigInt(reader.range) - 1n < head ? from + BigInt(reader.range) - 1n : head;
    try { return { events: await collect(c, protocol, from, to), to }; } catch (e: any) {
      const text = `${e?.details ?? ''} ${e?.shortMessage ?? ''} ${e?.message ?? ''}`;
      if (BUSY.test(text) || !TOO_WIDE.test(text) || reader.range <= 10) throw e;
      if (!reader.publicLogs && env().network.id !== 31337 && env().rpcUrl !== env().network.rpcUrl) reader.publicLogs = true;
      else reader.range = Math.max(10, Math.floor(reader.range / 4));
    }
  }
}

function decode(abi: any, l: RawLog, source: Ev['source']): Ev | null {
  try {
    const { eventName, args } = decodeEventLog({ abi, data: l.data, topics: l.topics }) as any;
    return { name: eventName, args, address: lower(l.address), block: BigInt(l.blockNumber), index: Number(BigInt(l.logIndex)), tx: l.transactionHash, source };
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
    for (let i = 0; i < maxChunks && at < head; i++) {
      const { events, to } = await collectNext(c, protocol, at + 1n, head);
      await d.tx(async (q) => {
        for (const e of events) {
          const fresh = await q('insert into chain_events (tx_hash, log_index, block, address, name, args) values ($1,$2,$3,$4,$5,$6) on conflict do nothing returning 1',
            [e.tx, e.index, e.block, e.address, e.name, JSON.stringify(e.args ?? {}, (_, v) => (typeof v === 'bigint' ? v.toString() : v))]);
          if (fresh.length) await apply(q, e, events, c, touched);
        }
        await q('insert into chain_state (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value', [cursorKey, to]);
      });
      at = to;
    }
    return at;
  });
  const synced = done ?? (await cursor()) ?? c.deployedAt - 1n;
  return { head, synced, behind: head > synced ? head - synced : 0n, touched: [...touched] };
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
async function collect(c: Contracts, protocol: Address, from: bigint, to: bigint): Promise<Ev[]> {
  const known = (await (await db()).query('select address from accounts')).map((r) => r.address as Address), { converter } = env();
  const source = new Map<string, [any, Ev['source']]>([[lower(protocol), [RovixProtocolAbi, 'protocol']], [lower(c.reserve), [RovixReserveAbi, 'reserve']], [lower(c.revenue), [RovixRevenueAbi, 'revenue']], ...(converter ? [[lower(converter), [RovixConverterAbi, 'converter']] as [string, [any, Ev['source']]]] : [])]);
  const out: Ev[] = [];
  const add = (ls: RawLog[]) => { for (const l of ls) { const [abi, src] = source.get(lower(l.address)) ?? [RovixAccountAbi, 'account' as const], e = decode(abi, l, src); if (e) out.push(e); } };
  const deposits = async (accounts: Address[]) => { for (const l of await logs(from, to, c.usdc, [TRANSFER, null, accounts.map(topic)])) { const e = decode(erc20, l, 'usdc'); if (e) out.push(e); } };

  const [first, ...rest] = chunk(known, 200);
  await Promise.all([logs(from, to, [...source.keys()].concat(first ?? []) as Address[]).then(add), ...(first ? [deposits(first)] : [])]);
  for (const some of rest) await Promise.all([logs(from, to, some).then(add), deposits(some)]);
  const fresh = [...new Set(out.filter((e) => e.name === 'AccountCreated').map((e) => lower(e.args.account)))].filter((a) => !known.includes(a));
  for (const some of chunk(fresh, 200)) await Promise.all([logs(from, to, some).then(add), deposits(some)]);
  return out.sort((a, b) => (a.block === b.block ? a.index - b.index : a.block < b.block ? -1 : 1));
}

const agentRow = async (q: Query, account: string, id: bigint) => (await q('select * from agents where account = $1 and chain_id_num = $2 for update', [account, id]))[0];

/** Take money an agent no longer has: reserved first when settling, free money first otherwise. */
async function takeFromAgent(q: Query, agentId: string, amount: bigint, first: 'held' | 'agent'): Promise<[string, bigint][]> {
  const a = L.agent(agentId), h = L.held(agentId), b = await balances(q, [a, h]);
  const [x, y] = first === 'held' ? [h, a] : [a, h];
  const fromX = amount < b.get(x)! ? amount : b.get(x)!;
  return [[x, fromX], [y, amount - fromX]];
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
    // Money coming back from the reserve is recorded by the redemption itself.
    if (from === lower(c.reserve) || !(await known(account))) return;
    const sale = all.find((x) => x.source === 'converter' && x.name === 'Converted' && x.tx === tx && lower(x.args.account) === account && x.args.usdcOut === a.value);
    await post(q, { type: sale ? 'conversion' : 'deposit', account, txHash: tx, memo: from, moves: [[L.vault(account), L.free(account), a.value]] });
    touched.add(account);
    return;
  }

  if (e.source === 'converter') {
    if (e.name === 'Converted') await post(q, { type: 'fee_received', account: lower(a.account), txHash: tx, moves: [[L.revenue, L.incomeConversions, a.spread]] });
    return;
  }

  if (e.source === 'revenue') {
    if (e.name === 'Deducted') await post(q, { type: 'revenue_deduction', txHash: tx, memo: a.reason, moves: [[L.deductions, L.revenue, a.amount]] });
    if (e.name === 'ShareSent') await post(q, { type: 'revenue_share', txHash: tx, memo: lower(a.to), moves: [[L.shares, L.revenue, a.amount]] });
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
      return;
    }
    case 'FrozenSet': await q('update accounts set frozen = $2 where address = $1', [account, a.frozen]); return;
    case 'AgentCreated':
      await q('insert into agents (id, account, chain_id_num, signer, name) values ($1,$2,$3,$4,$5)', [newId('agt'), account, a.agentId, lower(a.signer), `Agent ${a.agentId}`]);
      return;
    case 'AgentSignerChanged': await q('update agents set signer = $3 where account = $1 and chain_id_num = $2', [account, a.agentId, lower(a.newSigner)]); return;
    case 'AgentStatusChanged':
      await q('update agents set status = $3, held = case when $3 = \'active\' then false else held end where account = $1 and chain_id_num = $2', [account, a.agentId, ['', 'active', 'suspended', 'disabled'][Number(a.status)]]);
      return;
    case 'LimitsChanged':
      await q('update agents set per_payment = $3, daily = $4, monthly = $5, approved_only = $6 where account = $1 and chain_id_num = $2', [account, a.agentId, cap(a.perPayment), cap(a.daily), cap(a.monthly), a.approvedPayeesOnly]);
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
      const [p] = await q('select * from payments where agent_id = $1 and nonce = $2 for update', [ag.id, a.nonce.toString()]);
      const inFlight = p && (p.status === 'authorized' || p.status === 'submitted');
      let paymentId = p?.id as string | undefined;
      if (p) await q("update payments set status = 'settled', fee = $2, tx_hash = $3, settled_at = now(), failure = null, failure_code = null where id = $1", [p.id, a.fee, tx]);
      else {
        // Submitted straight to the contract, without Rovix. Still recorded in full.
        paymentId = newId('pay');
        await q(`insert into payments (id, rail, account, agent_id, signer, payee, amount, fee, max_fee, nonce, ref, status, direct, tx_hash, settled_at)
                 values ($1,'account',$2,$3,$4,$5,$6,$7,$7,$8,$9,'settled',true,$10,now())`, [paymentId, account, ag.id, ag.signer, lower(a.payee), a.amount, a.fee, a.nonce.toString(), a.ref, tx]);
      }
      const parts = await takeFromAgent(q, ag.id, total, inFlight ? 'held' : 'agent');
      await post(q, { type: 'payment', account, agentId: ag.id, paymentId, txHash: tx, memo: lower(a.payee), moves: [
        ...parts.map(([from, v]) => [from, L.vault(account), v] as [string, string, bigint]), [L.revenue, L.incomePayments, a.fee]] });
      // The fee that was held can be more than the fee that was charged.
      if (inFlight && p.fee > a.fee) await releaseHold(q, ag.id, account, p.id, BigInt(p.fee) - BigInt(a.fee));
      if (p?.request_id) await q("update payment_requests set status = 'paid', payment_id = $2 where id = $1", [p.request_id, p.id]);
      await issueReceipt(q, paymentId!);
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
