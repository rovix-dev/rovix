import { mkdtempSync } from 'node:fs';
import { expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

it('starts, lists its tools and explains missing settings', async () => {
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(new StdioClientTransport({ command: 'node', args: ['packages/mcp/dist/index.js'], env: { PATH: process.env.PATH!, HOME: mkdtempSync('/tmp/rovix-mcp-'), ROVIX_API_URL: '' } }));
  const { tools } = await c.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual(['rovix_budget', 'rovix_connect', 'rovix_desk', 'rovix_fetch', 'rovix_pay_address', 'rovix_pay_request', 'rovix_payments', 'rovix_private_ask', 'rovix_private_credit', 'rovix_return_change', 'rovix_token_verdict', 'rovix_trade']);
  const r: any = await c.callTool({ name: 'rovix_budget', arguments: {} });
  expect(r.isError).toBe(true); expect(r.content[0].text).toContain('ROVIX_API_URL');
  await c.close();
});
