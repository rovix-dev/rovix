import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
for (const v of ['0.3.0', '0.3.1', '0.4.0', '0.5.0']) {
  const u = `https://www.rovix.sbs/sdk/rovix-mcp-${v}.tgz`; const h = createHash('sha256').update(Buffer.from(await (await fetch(u)).arrayBuffer())).digest('hex').slice(0, 12);
  const c = new Client({ name: 't', version: '1' }); await c.connect(new StdioClientTransport({ command: 'npx', args: ['-y', u], env: { PATH: process.env.PATH!, HOME: mkdtempSync('/tmp/h-'), ROVIX_API_URL: '' } }));
  console.log('OUT mcp', v, h, (await c.listTools()).tools.length, 'tools'); await c.close();
}
const d = mkdtempSync('/tmp/s-'); execFileSync('npm', ['init', '-y'], { cwd: d }); execFileSync('npm', ['i', 'https://www.rovix.sbs/sdk/rovix-sdk-0.5.0.tgz'], { cwd: d });
console.log('OUT sdk', execFileSync('node', ['--input-type=module', '-e', "import('@rovix/sdk').then(m=>console.log(typeof m.Rovix, typeof m.RovixProvider.prototype.tool, typeof m.Rovix.prototype.returnChange))"], { cwd: d }).toString().trim());
