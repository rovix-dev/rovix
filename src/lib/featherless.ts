/**
 * Featherless runs open models and says on its pricing page that pay-as-you-go access may be
 * resold (read 27 December 2026). It lists over 50,000 models, most of them copies and hobby
 * versions, so Rovix offers the ones published by the labs that made them.
 */
export const FEATHERLESS = 'https://api.featherless.ai/v1';
const LABS = new Set(['deepseek-ai', 'Qwen', 'openai', 'zai-org', 'moonshotai', 'MiniMaxAI', 'mistralai', 'meta-llama', 'meta-models', 'google', 'nvidia', 'NousResearch', 'tencent', 'microsoft', 'ibm-granite', 'allenai', 'CohereLabs', 'Amazon-FMR', 'inclusionAI', 'baidu', 'stepfun-ai', 'XiaomiMiMo', 'ByteDance-Seed', 'LiquidAI', 'HuggingFaceTB', 'arcee-ai', 'upstage', 'LGAI-EXAONE', 'swiss-ai']);
/** Versions that do not hold a conversation: raw bases, embeddings, filters, scanners, voices. */
const NOT_CHAT = /(-base|-pt|embed\w*|rerank\w*|guard\w*|safeguard\w*|ocr\w*|tts|asr|reward\w*|prm|formalizer\w*|prover\w*)(-|$)/i, RAW = /^(Qwen\/Qwen[\d.]+(-Coder|-Math)?-[\d.]+B|google\/gemma-\d-\w+|NousResearch\/(Meta-)?Llama-[\d.]+-\d+B|meta-llama\/(Meta-)?Llama-[\d.]+-\d+B)$/;

/**
 * Artificial Analysis Intelligence Index, version 5, as published in December 2026. Only models
 * with a published score are here, because rovix/auto never picks one nobody has measured.
 */
export const SCORES: Record<string, number> = {
  'moonshotai/Kimi-K3.1-Pro': 43, 'deepseek-ai/DeepSeek-V4.1-Flash-1214': 40, 'zai-org/GLM-5.3': 32, 'meta-models/Muse-Glimmer-1.5-30B': 31, 'zai-org/GLM-5.3-Flash': 26, 'Qwen/Qwen4-35B-A3B': 25,
};
// Qwen's third generation and later put chat in the plain name, so those are kept.
const plain = (id: string) => RAW.test(id) && !/^Qwen\/Qwen(3|[4-9])/.test(id);
export const offered = (m: any): boolean => typeof m?.id === 'string' && LABS.has(m.id.split('/')[0]) && !m.is_gated && m.available_on_current_plan !== false && Number(m.context_length) >= 8192 && !NOT_CHAT.test(m.id) && !plain(m.id);

/** The most used models first. Pages come back part-filled, with fewer than asked for, so it takes four to hold everything above. The key goes along, so what our plan cannot run is marked. */
export async function listModels(url: string, key: string): Promise<{ data: any[]; keyWorks: boolean }> {
  const page = async (n: number) => { const r = await fetch(`${url}/models?per_page=1000&page=${n}`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000), cache: 'no-store' }); if (!r.ok) throw new Error(`the model list answered ${r.status}`); return (((await r.json()) as any).data ?? []) as any[]; };
  // The first page has nearly all of what people use. A later one that fails only makes the list shorter.
  const all = (await Promise.all([page(1), ...[2, 3, 4].map((n) => page(n).catch(() => []))])).flat(), seen = new Set<string>();
  return { keyWorks: all.some((m) => 'available_on_current_plan' in m), data: all.filter((m) => offered(m) && !seen.has(m.id) && seen.add(m.id)).map((m) => ({
    id: m.id, name: m.id.split('/')[1], context_length: m.context_length, max_tokens: m.max_completion_tokens, pricing: { prompt: m.pricing?.prompt, completion: m.pricing?.completion },
    architecture: { input_modalities: m.features?.image_input ? ['text', 'image'] : ['text'] }, supported_parameters: [...(m.features?.tool_use ? ['tools'] : []), 'response_format'],
    ...(SCORES[m.id] ? { benchmarks: { artificial_analysis: { intelligence_index: SCORES[m.id] } } } : {}),
  })) };
}
