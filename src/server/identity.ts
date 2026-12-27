import { getAddress, keccak256, parseAbi, parseEventLogs, stringToHex, type Address, type Hex } from 'viem';
import { SITE } from '@/content/site';
import { db, newId, type Row } from './db';
import { env } from './env';
import { lower, pub } from './chain';
import { ApiError, notFound } from './errors';

/**
 * A public name for an agent in the ERC-8004 registry on Base, and a daily statement beside it.
 * The owner registers from their own wallet, so the name is theirs. Rovix posts the statements
 * from its server wallet, because the registry does not let anyone vouch for their own agent.
 */
export const identityAbi = parseAbi(['function register(string agentURI) returns (uint256)', 'function ownerOf(uint256) view returns (address)', 'event Registered(uint256 indexed agentId, string agentURI, address indexed owner)']);
export const reputationAbi = parseAbi(['function giveFeedback(uint256 agentId, int128 value, uint8 valueDecimals, string tag1, string tag2, string endpoint, string feedbackURI, bytes32 feedbackHash)']);

/** Links an agent to the registration its owner just made. The address in it has to be this agent's own, so nobody can claim another's. */
export async function link(agent: Row, owner: string, origin: string, txHash: Hex): Promise<bigint> {
  const reg = env().registries; if (!reg) throw new ApiError(409, 'no_registry', 'There is no agent registry on this network.');
  const r = await pub().waitForTransactionReceipt({ hash: txHash, timeout: 30_000 }).catch(() => null);
  if (!r) throw new ApiError(504, 'not_confirmed', 'The network has not confirmed this yet. Try again in a moment.');
  const e = parseEventLogs({ abi: identityAbi, eventName: 'Registered', logs: r.logs.filter((l) => lower(l.address) === lower(reg.identity)) })[0];
  if (r.status !== 'success' || !e || lower(e.args.owner) !== lower(owner) || e.args.agentURI !== `${origin}/api/v1/identities/${agent.id}`) throw new ApiError(409, 'not_this_agent', 'That transaction did not register this agent from your wallet.');
  const d = await db();
  await d.query('insert into identities (agent_id, number, tx_hash) values ($1,$2,$3) on conflict (agent_id) do nothing', [agent.id, e.args.agentId, txHash]);
  return (await d.query('select number from identities where agent_id = $1', [agent.id]))[0].number;
}

const load = async (agentId: string) => { const [x] = await (await db()).query('select i.*, a.name, a.purpose, a.status from identities i join agents a on a.id = i.agent_id where i.agent_id = $1', [agentId]); if (!x) throw notFound('A public agent with this ID'); return x; };

/** The file the registry points at, in the shape ERC-8004 asks for. */
export async function registration(origin: string, agentId: string) {
  const x = await load(agentId), { network, registries } = env();
  return {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1', name: x.name, description: x.purpose || 'An AI agent with a spending account on Rovix.', image: `${origin}/logo.png`,
    services: [{ name: 'web', endpoint: `${origin}/analytics/${agentId}` }], active: x.status === 'active', x402Support: true,
    registrations: [{ agentId: Number(x.number), agentRegistry: `eip155:${network.id}:${getAddress(registries!.identity)}` }], supportedTrust: ['reputation'],
  };
}

export async function publicAgent(agentId: string) {
  const x = await load(agentId), rows = await (await db()).query("select id, to_char(day, 'YYYY-MM-DD') as day, body, hash, tx_hash from statements where agent_id = $1 order by day desc limit 60", [agentId]);
  return { agent: { id: agentId, name: x.name, purpose: x.purpose, number: x.number, registry: env().registries!.identity, txHash: x.tx_hash, since: x.created_at }, statements: rows.map((s) => ({ id: s.id, day: s.day, hash: s.hash, txHash: s.tx_hash, ...JSON.parse(s.body).activity })) };
}
/** Byte for byte what was hashed, so anyone can check it against the chain. */
export async function statement(id: string): Promise<string> { const [s] = await (await db()).query('select body from statements where id = $1', [id]); if (!s) throw notFound('That statement'); return s.body; }

/** Write a statement for every finished day a public agent did something, then post each one once. */
export async function postStatements(origin: string, submit: (registry: Address, args: any[], id: string) => Promise<unknown>): Promise<number> {
  const reg = env().registries; if (!reg) return 0;
  const d = await db();
  const due = await d.query(`select i.agent_id, i.number, to_char(x.day, 'YYYY-MM-DD') as day, x.* from identities i join agents a on a.id = i.agent_id join lateral (
      select (r.created_at at time zone 'UTC')::date as day, count(*)::int as receipts, count(*) filter (where r.data->>'rail' = 'models')::int as calls, count(*) filter (where r.data->>'rail' <> 'models')::int as payments,
        coalesce(sum((r.data->>'amount')::numeric + (r.data->>'fee')::numeric) filter (where r.data->>'rail' = 'models'), 0)::text as ai, coalesce(sum((r.data->>'amount')::numeric + (r.data->>'fee')::numeric) filter (where r.data->>'rail' <> 'models'), 0)::text as paid
      from receipts r where lower(r.data->>'account') = a.account and r.data->>'agentId' = a.chain_id_num::text and r.created_at >= date_trunc('day', i.created_at at time zone 'UTC') at time zone 'UTC' and (r.created_at at time zone 'UTC')::date < (now() at time zone 'UTC')::date group by 1) x on true
    where not exists (select 1 from statements s where s.agent_id = i.agent_id and s.day = x.day) order by x.day limit 50`);
  for (const x of due) {
    const [{ refused }] = await d.query("select count(*)::int as refused from payments where agent_id = $1 and status = 'failed' and (created_at at time zone 'UTC')::date = $2::date", [x.agent_id, x.day]);
    const body = JSON.stringify({ type: `${SITE}/docs/record#statement-v1`, agentRegistry: `eip155:${env().network.id}:${getAddress(reg.identity)}`, agentId: Number(x.number), day: x.day, activity: { receipts: x.receipts, payments: x.payments, paid: x.paid, aiCalls: x.calls, spentOnAi: x.ai, failed: refused }, units: 'USDC, six decimals', issuedBy: 'Rovix' });
    await d.query('insert into statements (id, agent_id, day, body, hash, receipts) values ($1,$2,$3,$4,$5,$6) on conflict (agent_id, day) do nothing', [newId('stm'), x.agent_id, x.day, body, keccak256(stringToHex(body)), x.receipts]);
  }
  const waiting = await d.query("select s.id, s.hash, s.receipts, to_char(s.day, 'YYYY-MM-DD') as day, i.number from statements s join identities i on i.agent_id = s.agent_id where s.sent_at is null and s.tries < 3 order by s.day limit 10");
  let sent = 0;
  for (const s of waiting) { await submit(reg.reputation, [s.number, BigInt(s.receipts), 0, 'rovix-statement', s.day, '', `${origin}/api/v1/statements/${s.id}`, s.hash], s.id); sent++; }
  return sent;
}
