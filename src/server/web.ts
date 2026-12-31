import { lookup } from 'node:dns';
import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { ApiError } from './errors';

/**
 * Opening an address that an AI model chose. It may have been talked into it, so this reaches
 * public websites and nothing else: no private network, no address of our host's own, and no
 * name that only looks public. The check is made on the address actually connected to.
 */
const closed = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) closed.addSubnet(net, bits, 'ipv4');
// Only 2000::/3 is public in IPv6, less the parts of it that carry an IPv4 address or are kept for special use.
const open6 = new BlockList(); open6.addSubnet('2000::', 3, 'ipv6');
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) closed.addSubnet(net, bits, 'ipv6');
export const isPublic = (ip: string) => { const v = isIP(ip); return v === 4 ? !closed.check(ip, 'ipv4') : v === 6 ? open6.check(ip, 'ipv6') && !closed.check(ip, 'ipv6') : false; };

const refuse = (why: string) => new ApiError(400, 'address_not_allowed', why), MOST = 1_000_000, WAIT = 30_000;
/** `local` lets a copy that runs on a test chain reach a test service on the same machine. */
export async function openWeb(to: string, init: { method?: string; headers?: HeadersInit; body?: unknown } = {}, local = false, wait = WAIT): Promise<Response> {
  const method = (init.method ?? 'GET').toUpperCase(), headers = Object.fromEntries(new Headers(init.headers)), body = init.body == null ? undefined : String(init.body), until = Date.now() + wait;
  let url: URL; try { url = new URL(to); } catch { throw refuse('That is not a web address.'); }
  for (let hops = 0; ; hops++) {
    const r = await once(url, method, headers, body, local, until), next = r.headers.get('location');
    // Follow only plain reads. A request that carries a payment goes to the address that asked for it and nowhere else.
    if (![301, 302, 303, 307, 308].includes(r.status) || !next || method !== 'GET' || headers['payment-signature'] || hops >= 3) return r;
    try { url = new URL(next, url); } catch { return r; }
  }
}

function once(url: URL, method: string, headers: Record<string, string>, body: string | undefined, local: boolean, until: number): Promise<Response> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!local && (url.protocol !== 'https:' || (url.port && url.port !== '443'))) throw refuse('Only public https addresses can be opened from here.');
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw refuse('Only public https addresses can be opened from here.');
  // A number in the address never goes through the lookup below, so it is looked at here.
  if (!local && isIP(host) && !isPublic(host)) throw refuse('That address is not on the public web.');
  const find: any = (name: string, o: any, done: any) => lookup(name, { ...o, all: true }, (e: Error | null, all: any) => {
    if (e) return done(e); const ok: { address: string; family: number }[] = local ? all : all.filter((x: { address: string }) => isPublic(x.address));
    if (!ok.length) return done(refuse('That address is not on the public web.')); if (o?.all) done(null, ok); else done(null, ok[0].address, ok[0].family);
  });
  return new Promise((yes, no) => {
    const left = until - Date.now(); if (left <= 0) return no(new ApiError(504, 'service_slow', 'The service took too long to answer.'));
    const req = (url.protocol === 'https:' ? https : http)(url, { method, lookup: find, agent: false, headers: { 'user-agent': 'Rovix agent (+https://www.rovix.sbs/docs/mcp)', accept: '*/*', ...headers, 'accept-encoding': 'identity', ...(body === undefined ? {} : { 'content-length': String(Buffer.byteLength(body)) }) } }, (res) => {
      const parts: Buffer[] = []; let size = 0; const out = new Headers();
      for (const [k, v] of Object.entries(res.headers)) if (k !== 'set-cookie' && v !== undefined) try { out.set(k, Array.isArray(v) ? v.join(', ') : v); } catch {}
      const finish = () => { clearTimeout(timer); const status = res.statusCode ?? 502, none = [204, 205, 304].includes(status) || method === 'HEAD'; yes(new Response(none ? null : Buffer.concat(parts), { status: status < 200 || status > 599 ? 502 : status, headers: out })); };
      res.on('data', (b: Buffer) => { size += b.length; if (size > MOST) { parts.push(b.subarray(0, b.length - (size - MOST))); res.removeAllListeners('data'); res.removeAllListeners('end'); res.destroy(); finish(); } else parts.push(b); });
      res.on('end', finish); res.on('error', no);
    });
    const timer = setTimeout(() => req.destroy(new ApiError(504, 'service_slow', 'The service took too long to answer.')), left);
    req.on('error', (e: any) => { clearTimeout(timer); no(e instanceof ApiError ? e : new ApiError(502, 'service_unreachable', 'The service could not be reached.')); });
    if (body !== undefined) req.write(body); req.end();
  });
}
