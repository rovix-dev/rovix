import { limited } from './api';
import { NotDeployed } from './chain';
import { NotReady, newId } from './db';
import { env } from './env';
import { ApiError } from './errors';
import { AUTO, agentForKey, chat, models } from './models';
import { rateLimit } from './auth';

const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-expose-headers': 'x-rovix-model, x-rovix-call' };
const reply = (v: unknown, status = 200) => Response.json(v, { status, headers: cors });

/** The same requests and answers as OpenAI's API, so existing tools only need a new address and key. */
export async function openai(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  const path = new URL(req.url).pathname.replace(/^\/v1\/?/, '').replace(/\/+$/, '');
  try {
    if (path === 'models' && req.method === 'GET') {
      await rateLimit(`models:${req.headers.get('x-real-ip') ?? 'local'}`, 120, 60);
      const all = await models(), fee = 1 + env().models!.feeBps / 10_000, row = (id: string, name: string, extra = {}) => ({ id, object: 'model', created: 0, owned_by: id.split('/')[0], name, ...extra });
      const auto = all.some((m) => m.score !== null) ? [row(AUTO, 'Auto', { description: 'The cheapest model that fits each request.' })] : [];
      return reply({ object: 'list', data: [...auto, ...all.map((m) => row(m.id, m.name, { context_length: m.context, pricing: { prompt: String(m.input * fee), completion: String(m.output * fee) }, input_modalities: m.accepts }))] });
    }
    if (path === 'chat/completions') {
      if (req.method !== 'POST') throw new ApiError(405, 'method_not_allowed', 'Use POST here.');
      const agent = await agentForKey(req.headers.get('authorization')), text = await limited(req, 4_000_000);
      let body: unknown; try { body = JSON.parse(text); } catch { throw new ApiError(400, 'invalid_json', 'The request body is not valid JSON.'); }
      const res = await chat(agent, body); for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
      return res;
    }
    throw new ApiError(404, 'unknown_endpoint', 'Rovix answers at /v1/models and /v1/chat/completions.');
  } catch (e) {
    if (e instanceof ApiError) return reply({ error: { message: e.message, type: e.status === 429 ? 'rate_limit_error' : e.status >= 500 ? 'api_error' : e.status === 401 ? 'authentication_error' : 'invalid_request_error', code: e.code, param: null } }, e.status);
    if (e instanceof NotReady || e instanceof NotDeployed) return reply({ error: { message: 'This Rovix deployment is not connected yet.', type: 'api_error', code: 'not_set_up', param: null } }, 503);
    const id = newId('err', 8); console.error(id, 'v1', path, e);
    return reply({ error: { message: `Something went wrong on our side. Quote ${id} if it keeps happening.`, type: 'api_error', code: 'internal_error', param: null } }, 500);
  }
}
