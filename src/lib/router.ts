/**
 * How rovix/auto picks a model: work out how hard the request is and what it needs, then
 * take the cheapest model that is good enough. Pure, so it can be tested without a network.
 */
export interface ModelInfo {
  id: string; name: string; context: number; maxOutput: number;
  /** US dollars per token. */
  input: number; output: number;
  accepts: string[]; supports: string[];
  /** An independent benchmark score from 0 to 100, where there is one. */
  score: number | null;
}
export interface Ask { level: 0 | 1 | 2; inputTokens: number; outputTokens: number; needs: { image: boolean; file: boolean; audio: boolean; tools: boolean; json: boolean } }

const HARD = /\b(prove|proof|theorem|derive|architect(ure)?|refactor|debug|race condition|deadlock|optimi[sz]e|complexity|algorithm|vulnerabilit\w+|audit|formal(ly)?|integral|differential equation|step[- ]by[- ]step|trade-?offs?|root cause|migration plan|smart contract)\b/i;
const CODE = /```|\bfunction\s*\w*\(|=>|\bclass \w+|\bdef \w+\(|\bSELECT\b.+\bFROM\b|#include|\bimport .+ from\b/;

const bytes = new TextEncoder(), size = (t: string) => bytes.encode(t).length;
export function read(body: any): Ask {
  const messages: any[] = Array.isArray(body?.messages) ? body.messages : [], parts = messages.flatMap((m) => (Array.isArray(m?.content) ? m.content : [{ type: 'text', text: typeof m?.content === 'string' ? m.content : '' }]));
  const text = parts.map((p) => (typeof p?.text === 'string' ? p.text : '')), kinds = new Set(parts.map((p) => p?.type)), tools = Array.isArray(body?.tools) && body.tools.length > 0;
  // Counted in bytes, because letters outside English take a token or more each.
  const chars = text.reduce((n, t) => n + size(t), 0) + (body?.response_format ? JSON.stringify(body.response_format).length : 0) + (tools ? JSON.stringify(body.tools).length : 0) + messages.reduce((n, m) => n + (m?.tool_calls ? JSON.stringify(m.tool_calls).length : 0), 0);
  const images = parts.filter((p) => p?.type === 'image_url' || p?.type === 'input_image').length;
  // Three characters to a token is on the high side for English, so a price worked out from this is rarely too low.
  const inputTokens = Math.ceil(chars / 3) + messages.length * 6 + images * 1500;
  const last = [...messages].reverse().find((m) => m?.role === 'user'), said = typeof last?.content === 'string' ? last.content : Array.isArray(last?.content) ? last.content.map((p: any) => p?.text ?? '').join(' ') : '';
  const effort = body?.reasoning_effort ?? body?.reasoning?.effort, signs = +HARD.test(said) + +CODE.test(said) + +(said.length > 4000) + +(inputTokens > 20_000);
  const level = effort === 'high' || effort === 'xhigh' || signs >= 2 ? 2 : signs === 1 || tools || said.length > 600 ? 1 : 0;
  return { level, inputTokens, outputTokens: Number(body?.max_completion_tokens ?? body?.max_tokens) || [300, 900, 2500][level], needs: { image: images > 0, file: kinds.has('file'), audio: kinds.has('input_audio'), tools, json: !!body?.response_format && body.response_format.type !== 'text' } };
}

/** Good enough means this share of the best score on offer, so the bar moves as models improve. */
const BAR = [0.35, 0.6, 0.85];

export const fits = (m: ModelInfo, a: Ask) =>
  m.context >= a.inputTokens + Math.min(a.outputTokens, m.maxOutput) && (!a.needs.image || m.accepts.includes('image')) && (!a.needs.file || m.accepts.includes('file')) && (!a.needs.audio || m.accepts.includes('audio'))
  && (!a.needs.tools || m.supports.includes('tools')) && (!a.needs.json || m.supports.includes('response_format') || m.supports.includes('structured_outputs'));
export const costOf = (m: ModelInfo, input: number, output: number) => m.input * input + m.output * output;

export function choose(models: ModelInfo[], a: Ask): ModelInfo | null {
  const scored = models.filter((m) => m.score !== null && m.score > 0), best = Math.max(0, ...scored.map((m) => m.score!));
  const able = scored.filter((m) => fits(m, a)); if (!able.length) return null;
  const good = able.filter((m) => m.score! >= best * BAR[a.level]), from = good.length ? good : [able.reduce((x, y) => (y.score! > x.score! ? y : x))];
  return from.reduce((x, y) => { const d = costOf(y, a.inputTokens, a.outputTokens) - costOf(x, a.inputTokens, a.outputTokens); return d < 0 || (d === 0 && y.score! > x.score!) ? y : x; });
}
