import { describe, expect, it } from 'vitest';
import { choose, read, type ModelInfo } from '@/lib/router';
import { charge, parseModels } from '@/server/models';
import { SCORES, listModels, offered } from '@/lib/featherless';

const m = (id: string, score: number | null, input: number, output: number, o: Partial<ModelInfo> = {}): ModelInfo => ({ id, name: id, context: 128_000, maxOutput: 16_000, input: input / 1e6, output: output / 1e6, accepts: ['text'], supports: ['tools', 'response_format'], score, ...o });
const LIST = [m('tiny', 20, 0.05, 0.1, { supports: [] }), m('small', 30, 0.1, 0.4), m('mid', 48, 0.5, 2), m('eyes', 45, 0.6, 2.5, { accepts: ['text', 'image'] }), m('big', 62, 3, 15), m('best', 70, 5, 25, { context: 1_000_000, accepts: ['text', 'image', 'file'] }), m('unknown', null, 0.001, 0.001)];
const ask = (content: any, o: object = {}) => read({ messages: [{ role: 'user', content }], ...o }), pick = (content: any, o?: object) => choose(LIST, ask(content, o))?.id;

describe('rovix/auto', () => {
  it('sends easy questions to a cheap model and hard ones to a strong one', () => {
    expect(pick('What is the capital of Ghana?')).toBe('small');
    expect(pick('Summarise this for me please. ' + 'The meeting covered many things. '.repeat(30))).toBe('mid');
    expect(pick('Debug this race condition step by step and prove the fix is right:\n```ts\nfunction a() {}\n```')).toBe('big');
    expect(pick('Hello', { reasoning_effort: 'high' })).toBe('big');
  });
  it('only picks models that can do what the request needs', () => {
    expect(pick([{ type: 'text', text: 'What is in this picture?' }, { type: 'image_url', image_url: { url: 'data:x' } }])).toBe('eyes');
    expect(pick('Go', { tools: [{ type: 'function', function: { name: 'x' } }] })).toBe('mid');
    expect(pick('word '.repeat(120_000))).toBe('best');
    expect(pick('word '.repeat(2_000_000))).toBeUndefined();
  });
  it('never picks a model nobody has scored', () => { expect(choose([LIST.at(-1)!], ask('Hi'))).toBeNull(); });
});

describe('the model list', () => {
  it('reads both common price formats, and leaves out what cannot be billed', () => {
    const got = parseModels({ data: [
      { id: 'a/one', name: 'One', pricing: { prompt: '0.000001', completion: '0.000002' }, context_length: 32000, architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] }, supported_parameters: ['tools'], benchmarks: { artificial_analysis: { intelligence_index: 41 } } },
      { id: 'b/two', type: 'language', pricing: { input: '0.000003', output: '0.000004' }, context_window: 200000, max_tokens: 8000, tags: ['tool-use'] },
      { id: 'c/router', pricing: { prompt: '-1', completion: '-1' } }, { id: 'd/free', pricing: { prompt: '0', completion: '0' } }, { id: 'e/none' }, { id: 'f/pictures', pricing: { prompt: '1', completion: '1' }, architecture: { output_modalities: ['image'] } }, { id: 'g/gone', pricing: { prompt: '1', completion: '1' }, expiration_date: '2020-01-01' },
    ] });
    expect(got.map((x) => x.id)).toEqual(['a/one', 'b/two']); expect(got[0]).toMatchObject({ score: 41, context: 32000, accepts: ['text', 'image'] }); expect(got[1]).toMatchObject({ input: 0.000003, maxOutput: 8000, supports: ['tools'], score: null });
  });
  it('rounds a price up to the smallest unit of USDC, never down', () => { expect(charge(0.000001, 0)).toBe(1n); expect(charge(0.0000001, 800)).toBe(1n); expect(charge(0.01, 800)).toBe(10800n); expect(charge(1, 800)).toBe(1080000n); });
});

describe('Featherless', () => {
  const f = (id: string, o: object = {}) => ({ id, is_gated: false, context_length: 262144, max_completion_tokens: 32768, pricing: { prompt: '0.0000001', completion: '0.0000006', input: 0.1, output: 0.6 }, available_on_current_plan: true, ...o });
  it('offers what the labs published, and leaves out copies, raw bases and what we cannot run', () => {
    for (const id of ['moonshotai/Kimi-K3.1-Pro', 'deepseek-ai/DeepSeek-V4.1-Flash-1214', 'Qwen/Qwen4-35B-A3B', 'Qwen/Qwen3-8B', 'Qwen/Qwen2.5-72B-Instruct', 'google/gemma-4-31B-it', 'openai/gpt-oss-120b', 'zai-org/GLM-5.3-Flash', 'mistralai/Mistral-Small-3.2-24B-Instruct-2506', 'nvidia/NVIDIA-Nemotron-3-Super-120B-A12B-BF16', ...Object.keys(SCORES)]) expect([id, offered(f(id))]).toEqual([id, true]);
    for (const id of ['OBLITERATUS/Qwen3.8-27B-OBLITERATED', 'hexgrad/Kokoro-82M', 'Qwen/Qwen3-Embedding-8B', 'Qwen/Qwen3-8B-Base', 'Qwen/Qwen2.5-0.5B', 'Qwen/Qwen3Guard-Gen-8B', 'openai/gpt-oss-safeguard-20b', 'google/gemma-4-E4B', 'NousResearch/Llama-3.2-1B', 'meta-llama/Llama-3.1-8B']) expect([id, offered(f(id))]).toEqual([id, false]);
    expect(offered(f('Qwen/Qwen3-8B', { is_gated: true }))).toBe(false); expect(offered(f('Qwen/Qwen3-8B', { available_on_current_plan: false }))).toBe(false); expect(offered(f('Qwen/Qwen3-8B', { context_length: undefined }))).toBe(false);
  });
  it('reads its list into prices, abilities and scores that rovix/auto can use', async () => {
    const real = globalThis.fetch, asked: string[] = [];
    globalThis.fetch = (async (u: any, i: any) => { asked.push(`${u} ${i.headers.authorization}`); return Response.json({ data: String(u).endsWith('page=1') ? [f('Qwen/Qwen4-35B-A3B', { features: { image_input: true }, pricing: { prompt: '0.00000006', completion: '0.00000036' } }), f('zai-org/GLM-5.3-Flash', { features: { tool_use: true }, pricing: { prompt: '0.00000015', completion: '0.0000005' } }), f('someone/copy')] : [f('Qwen/Qwen4-35B-A3B'), f('deepseek-ai/DeepSeek-V4.1-Flash-1214')] }); }) as any;
    try {
      const l = await listModels('https://x.test/v1', 'k'), m = parseModels(l); expect(l.keyWorks).toBe(true); expect(asked).toHaveLength(2); expect(asked[0]).toContain('Bearer k'); expect(m.map((x) => x.id)).toEqual(['Qwen/Qwen4-35B-A3B', 'zai-org/GLM-5.3-Flash', 'deepseek-ai/DeepSeek-V4.1-Flash-1214']);
      expect(m[0]).toMatchObject({ input: 6e-8, maxOutput: 32768, accepts: ['text', 'image'], supports: ['response_format'], score: 25 }); const go = (c: any, o?: object) => choose(m, ask(c, o))?.id;
      expect(go('Hello')).toBe('Qwen/Qwen4-35B-A3B'); expect(go('Hello', { reasoning_effort: 'high' })).toBe('deepseek-ai/DeepSeek-V4.1-Flash-1214'); expect(go('Go', { tools: [{ type: 'function' }] })).toBe('zai-org/GLM-5.3-Flash');
    } finally { globalThis.fetch = real; }
  });
});
