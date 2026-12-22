import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { RovixError, type Rovix } from '@rovix/sdk';
import { connect } from '@rovix/sdk/node';

let client: Rovix | undefined;
/** Connects by itself once the owner has approved this agent. Until then, every tool answers with the link to approve. */
const rovix = async () => (client ??= await connect({ wait: false }));

const usd = (v: string | bigint) => { const n = BigInt(v); return `$${n / 1_000_000n}.${(n % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '').padEnd(2, '0')}`; };
const units = (dollars: number) => BigInt(Math.round(dollars * 1e6));
const say = (text: string) => ({ content: [{ type: 'text' as const, text }] });
const run = async (fn: () => Promise<string>) => {
  try { return say(await fn()); } catch (e) { return { ...say(e instanceof RovixError && e.code === 'not_connected' ? e.message : e instanceof RovixError ? `Not paid (${e.code}): ${e.message}` : `Failed: ${(e as Error).message}`), isError: true }; }
};
const summary = (p: any) => `Paid ${usd(p.amount)} plus a ${usd(p.fee)} fee. Payment ${p.id}, receipt ${p.receipt?.id ?? p.receiptId}, ${p.status === 'accepted' ? 'paid in credits' : `settled in ${p.txHash}`}.`;

const server = new McpServer({ name: 'rovix', version: '0.2.0' });

server.registerTool('rovix_connect', { title: 'Connect to Rovix', description: "Connect this agent to its owner's Rovix account. Returns a link for the owner to open and approve, or confirms that it is already connected. Show the owner the link and the code exactly as given.", inputSchema: {}, annotations: { readOnlyHint: true } }, () => run(async () => {
  const s = await (await rovix()).status();
  return `Connected as ${s.name}. Ready to spend ${usd(s.available)}.`;
}));

server.registerTool('rovix_budget', { title: 'Check budget', description: "This agent's money, limits and what is left today and this 30-day period.", inputSchema: {}, annotations: { readOnlyHint: true } }, () => run(async () => {
  const s = await (await rovix()).status();
  return [`${s.name} is ${s.status}.`, `Ready to spend: ${usd(s.available)} from the account, ${usd(s.credits)} in credits.`, `Limit per payment: ${usd(s.limits.perPayment)}.`, `Left today: ${usd(s.leftToday)} of ${usd(s.limits.daily)}.`, `Left this 30-day period: ${usd(s.leftThisMonth)} of ${usd(s.limits.monthly)}.`,
    s.limits.approvedPayeesOnly ? `Can only pay: ${s.payees.join(', ') || 'nobody yet'}.` : 'Can pay any address.', s.categories ? `Allowed service types: ${s.categories.join(', ')}.` : ''].filter(Boolean).join('\n');
}));

server.registerTool('rovix_pay_request', { title: 'Pay a payment request', description: 'Pay a Rovix payment request (an ID starting with req_). Moves real money within the owner\'s limits.', inputSchema: { request_id: z.string().startsWith('req_'), max_usd: z.number().positive().describe('Refuse if the total, fee included, is more than this many dollars') }, annotations: { destructiveHint: true, idempotentHint: true } },
  ({ request_id, max_usd }) => run(async () => summary(await (await rovix()).pay({ requestId: request_id }, { maxTotal: units(max_usd), idempotencyKey: `mcp_${request_id}` }))));

server.registerTool('rovix_pay_address', { title: 'Pay an address', description: 'Send USDC on Base to an address, within the owner\'s limits. This cannot be undone.', inputSchema: { payee: z.string().regex(/^0x[0-9a-fA-F]{40}$/), amount_usd: z.number().positive(), idempotency_key: z.string().min(1).max(100).describe('A unique name for this payment. Reuse it only to retry the same payment.') }, annotations: { destructiveHint: true, idempotentHint: true } },
  ({ payee, amount_usd, idempotency_key }) => run(async () => summary(await (await rovix()).pay({ payee, amount: units(amount_usd) }, { rail: 'account', idempotencyKey: idempotency_key }))));

server.registerTool('rovix_fetch', { title: 'Call a paid service', description: 'Call a web address and pay if it asks for payment (HTTP 402). Returns the response.', inputSchema: { url: z.url(), method: z.enum(['GET', 'POST', 'PUT', 'DELETE']).default('GET'), body: z.string().optional(), content_type: z.string().default('application/json'), max_usd: z.number().positive().describe('The most this call may cost, in dollars') }, annotations: { destructiveHint: true, openWorldHint: true } },
  ({ url, method, body, content_type, max_usd }) => run(async () => {
    const r = await (await rovix()).fetch(url, { method, body, headers: body ? { 'content-type': content_type } : {} }, { maxTotal: units(max_usd), allowExact: true });
    const text = await r.text();
    return `Status ${r.status}\n\n${text.length > 40_000 ? `${text.slice(0, 40_000)}\n[cut at 40,000 characters]` : text}`;
  }));

server.registerTool('rovix_payments', { title: 'Recent payments', description: "This agent's latest payments and their status.", inputSchema: { limit: z.number().int().min(1).max(50).default(10) }, annotations: { readOnlyHint: true } }, ({ limit }) => run(async () => {
  const rows = (await (await rovix()).payments()).slice(0, limit) as any[];
  return rows.length ? rows.map((p) => `${p.createdAt}  ${usd(p.amount)} to ${p.serviceName ?? p.payee}  ${p.status}${p.failure ? ` (${p.failure.message})` : ''}  ${p.id}`).join('\n') : 'No payments yet.';
}));

await server.connect(new StdioServerTransport());
