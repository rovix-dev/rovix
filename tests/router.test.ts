import { describe, expect, it } from 'vitest';
import { choose, read, type ModelInfo } from '@/lib/router';
import { charge, parseModels } from '@/server/models';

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
