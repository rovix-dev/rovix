import { RovixError, decode, encode, request } from './client';
import type { Receipt } from './protocol';

export interface PaywallOptions {
  /** A Rovix API key with the "provider" permission. Keep it on the server. */
  apiKey: string;
  serviceId: string;
  apiUrl: string;
  fetch?: typeof fetch;
}
export type Gate = { paid: true; receipt: Receipt; headers: Record<string, string> } | { paid: false; response: Response };

/** For services: charge agents per call, without building billing. */
export class RovixProvider {
  private readonly api: string;
  private readonly http: typeof fetch;
  constructor(private readonly o: PaywallOptions) {
    if (!o.apiKey || !o.serviceId || !o.apiUrl) throw new RovixError('missing_options', 'Set apiKey, serviceId and apiUrl.');
    this.api = `${o.apiUrl.replace(/\/+$/, '')}/api/v1`;
    this.http = o.fetch ?? globalThis.fetch.bind(globalThis);
  }

  private call(method: string, path: string, body?: unknown) {
    return request(this.http, this.api + path, { method, headers: { authorization: `Bearer ${this.o.apiKey}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  }

  /** Ask for a payment. `quantity` multiplies the unit price of a metered service. */
  async createRequest(p: { quantity?: number | string; memo?: string; expiresIn?: number } = {}): Promise<any> { return (await this.call('POST', '/payment-requests', { serviceId: this.o.serviceId, ...p })).request; }

  /** Accept a receipt once. Throws if it is for another service, too small, refunded or already used. */
  async acceptReceipt(id: string, quantity: number | string = 1): Promise<Receipt> { return (await this.call('POST', `/receipts/${encodeURIComponent(id)}/consume`, { serviceId: this.o.serviceId, quantity })).receipt; }

  refund(p: { paymentId: string; amount?: string; txHash?: string; reason?: string }): Promise<any> { return this.call('POST', '/refunds', p); }

  /** Gate one request. Returns either a paid receipt or the 402 response to send back. */
  async gate(req: Request, p: { quantity?: number | string; memo?: string } = {}): Promise<Gate> {
    const header = req.headers.get('payment-signature');
    if (header) {
      let id: unknown;
      try { id = decode(header)?.payload?.receiptId; } catch { return { paid: false, response: plainError(400, 'The payment header could not be read.') }; }
      if (typeof id !== 'string' || !id) return { paid: false, response: plainError(400, 'The payment header has no receipt.') };
      try {
        const receipt = await this.acceptReceipt(id, p.quantity ?? 1);
        return { paid: true, receipt, headers: { 'payment-response': encode({ success: true, transaction: receipt.txHash, network: `eip155:${receipt.chainId}`, payer: receipt.account }) } };
      } catch (e) {
        if (!(e instanceof RovixError) || e.status >= 500 || e.status === 0) return { paid: false, response: plainError(503, 'The payment could not be checked. Try again with the same receipt.') };
        return { paid: false, response: await this.challenge(req, p, e.message) };
      }
    }
    try { return { paid: false, response: await this.challenge(req, p, 'Payment is required.') }; }
    catch { return { paid: false, response: plainError(503, 'Payments are not available right now.') }; }
  }

  private async challenge(req: Request, p: { quantity?: number | string; memo?: string }, error: string): Promise<Response> {
    const body = await this.need(req.url, p, error);
    return new Response(JSON.stringify(body), { status: 402, headers: { 'content-type': 'application/json', 'payment-required': encode(body), 'cache-control': 'no-store' } });
  }

  /** What to pay and how. A service that takes stocks says which, and the price stays in dollars. */
  private async need(url: string, p: { quantity?: number | string; memo?: string }, error: string) {
    const r = await this.createRequest(p), stocks: string[] = r.stocks ?? [];
    return {
      x402Version: 2, error, resource: { url, description: r.memo ?? r.service, mimeType: 'application/json' },
      accepts: [{ scheme: 'rovix', network: r.network, amount: r.amount, asset: r.asset, payTo: r.payee, maxTimeoutSeconds: 900, extra: { requestId: r.id, api: this.o.apiUrl, service: r.service, rails: [...(r.acceptsCredits ? ['credits'] : []), 'account', ...(stocks.length ? ['stock'] : [])], ...(stocks.length ? { stocks } : {}) } }],
    };
  }

  /**
   * Charge for a tool on an MCP server. Wrap its handler:
   * `server.registerTool('search', { inputSchema }, provider.tool('search', handler))`.
   * An agent that has not paid gets the price, and one that has gets the answer.
   */
  tool<A, R extends object>(name: string, handler: (args: A, extra: any) => R | Promise<R>, price: (args: A) => { quantity?: number | string; memo?: string } = () => ({})) {
    return async (args: A, extra: any): Promise<any> => {
      const p = price(args), id = extra?._meta?.['x402/payment']?.payload?.receiptId, refuse = async (why: string) => { const need = await this.need(`mcp://tool/${name}`, p, why); return { isError: true, structuredContent: need, content: [{ type: 'text', text: JSON.stringify(need) }] }; };
      if (typeof id !== 'string' || !id) return refuse('Payment is required.');
      let receipt: Receipt;
      try { receipt = await this.acceptReceipt(id, p.quantity ?? 1); } catch (e) {
        if (e instanceof RovixError && e.status >= 400 && e.status < 500) return refuse(e.message);
        return { isError: true, content: [{ type: 'text', text: 'The payment could not be checked. Try again with the same receipt.' }] };
      }
      const out: any = await handler(args, extra);
      return { ...out, _meta: { ...out?._meta, 'x402/payment-response': { success: true, transaction: receipt.txHash, network: `eip155:${receipt.chainId}`, payer: receipt.account } } };
    };
  }

  /** Wrap a Request -> Response handler, as used by Next.js, Hono, Bun, Deno and Workers. */
  protect(handler: (req: Request, receipt: Receipt) => Response | Promise<Response>, price: (req: Request) => { quantity?: number | string; memo?: string } = () => ({})) {
    return async (req: Request): Promise<Response> => {
      const g = await this.gate(req, price(req));
      if (!g.paid) return g.response;
      const res = await handler(req, g.receipt), out = new Response(res.body, res);
      for (const [k, v] of Object.entries(g.headers)) out.headers.set(k, v);
      return out;
    };
  }

  /** Express middleware. The receipt is on `req.rovix`. */
  express(price: (req: any) => { quantity?: number | string; memo?: string } = () => ({})) {
    return async (req: any, res: any, next: (e?: unknown) => void) => {
      try {
        const h = new Headers(); if (req.headers['payment-signature']) h.set('payment-signature', String(req.headers['payment-signature']));
        const g = await this.gate(new Request(`${req.protocol ?? 'http'}://${req.headers.host ?? 'localhost'}${req.originalUrl ?? req.url}`, { headers: h }), price(req));
        if (g.paid) { req.rovix = g.receipt; for (const [k, v] of Object.entries(g.headers)) res.setHeader(k, v); return next(); }
        res.statusCode = g.response.status; g.response.headers.forEach((v, k) => res.setHeader(k, v)); res.end(await g.response.text());
      } catch (e) { next(e); }
    };
  }
}
const plainError = (status: number, message: string) => new Response(JSON.stringify({ error: { message } }), { status, headers: { 'content-type': 'application/json' } });
