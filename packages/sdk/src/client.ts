import { getAddress, verifyTypedData, type Address, type Hex } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { paymentTypedData, receiptHash, receiptTypedData, requestMessage, stockPaymentTypedData, tradeTypedData, voucherTypedData, type Receipt } from './protocol';

/** What pays: the agent's USDC, its credits, or a tokenized stock the owner lets it use. */
export type Rail = 'account' | 'credits' | 'stock';

export interface RovixOptions {
  /** The Rovix account that funds this agent. */
  account: Address | string;
  /** The agent's number inside that account. */
  agentId: number | string | bigint;
  /** The agent's own private key. It signs payments and never leaves this process. */
  privateKey: Hex | string;
  /** Where the Rovix API lives, for example https://your-rovix-site.com */
  apiUrl: string;
  fetch?: typeof fetch;
}

export interface Payment {
  id: string; rail: Rail; status: 'authorized' | 'submitted' | 'settled' | 'accepted' | 'failed' | 'refunded';
  payee: Address; amount: string; fee: string; total: string; serviceId: string | null; requestId: string | null;
  /** Set when a stock paid for it. `spent` is in the token's own units, with 8 decimals. */
  stock: { symbol: string; address: Address; spent: string | null } | null;
  failure: { code: string; message: string } | null; txHash: Hex | null; receipt: Receipt | null; createdAt: string; settledAt: string | null;
}
export interface Quote {
  rail: Rail; payee: Address; amount: string; fee: string; feeBps: number; total: string; requestId: string | null;
  allowed: boolean; reason: { check: string; code: string; message: string } | null; sign: Record<string, string>;
}
export type PayTarget = { requestId: string } | { payee: string; amount: string | bigint; ref?: Hex };

export class RovixError extends Error {
  constructor(public code: string, message: string, public status = 0, public detail: Record<string, any> = {}) { super(message); this.name = 'RovixError'; }
}

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const randomNonce = () => BigInt(`0x${Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')}`);

/** An agent's wallet. Pays within the limits its owner set, and nothing beyond them. */
export class Rovix {
  readonly signer: PrivateKeyAccount;
  readonly account: Address;
  readonly agentId: string;
  private readonly api: string;
  private readonly http: typeof fetch;
  private chainId?: number;

  constructor(o: RovixOptions) {
    if (!o.privateKey) throw new RovixError('missing_key', "Set the agent's private key.");
    const key = o.privateKey.startsWith('0x') ? o.privateKey : `0x${o.privateKey}`;
    this.signer = privateKeyToAccount(key as Hex);
    this.account = getAddress(o.account);
    this.agentId = String(o.agentId);
    this.api = `${o.apiUrl.replace(/\/+$/, '')}/api/v1`;
    this.http = o.fetch ?? globalThis.fetch.bind(globalThis);
  }

  /** Read ROVIX_ACCOUNT, ROVIX_AGENT_ID, ROVIX_AGENT_KEY and ROVIX_API_URL from the environment. */
  static fromEnv(e: Record<string, string | undefined> = (globalThis as any).process?.env ?? {}): Rovix {
    const get = (k: string) => { if (!e[k]) throw new RovixError('missing_env', `Set ${k}.`); return e[k]!; };
    return new Rovix({ account: get('ROVIX_ACCOUNT'), agentId: get('ROVIX_AGENT_ID'), privateKey: get('ROVIX_AGENT_KEY'), apiUrl: get('ROVIX_API_URL') });
  }

  /** The agent this key belongs to, once its owner has approved it. Until then, null. */
  static async find(apiUrl: string, privateKey: string, http: typeof fetch = globalThis.fetch.bind(globalThis)): Promise<Rovix | null> {
    const signer = privateKeyToAccount(privateKey as Hex), url = new URL(`${apiUrl.replace(/\/+$/, '')}/api/v1/agent/link`), ts = String(Math.floor(Date.now() / 1000));
    try {
      const { account, agentId } = await request(http, url.href, { headers: { accept: 'application/json', 'x-rovix-signer': signer.address, 'x-rovix-timestamp': ts, 'x-rovix-signature': await signer.signMessage({ message: requestMessage('GET', url.pathname, '', ts) }) } });
      return new Rovix({ account, agentId, privateKey, apiUrl, fetch: http });
    } catch (e) { if (e instanceof RovixError && e.code === 'not_linked') return null; throw e; }
  }

  /** Balance, limits and what is left of each budget. */
  async status(): Promise<any> { return (await this.call('GET', '/agent')).agent; }
  async payments(): Promise<Payment[]> { return (await this.call('GET', '/agent/payments')).payments; }
  async payment(id: string): Promise<Payment> { return (await this.call('GET', `/agent/payments/${encodeURIComponent(id)}`)).payment; }

  /** The price, the fee, and whether the owner's limits allow it. Moves nothing. */
  quote(target: PayTarget, rail: Rail = 'account', stock?: string): Promise<Quote> { return this.call('POST', '/quotes', { rail, ...(stock ? { stock } : {}), ...plain(target) }); }

  /**
   * Trade on this agent's desk, within the limits its owner set. Whether that is pretend or real
   * money is up to the owner: `practice` in the answer says which. `usd` has six decimals and
   * `units` has eight. With real money the agent signs the trade here, and Base enforces it.
   */
  async trade(order: { market: string; side: 'buy' | 'sell'; usd?: bigint; units?: bigint }): Promise<{ practice: boolean; id: string; market: string; side: string; units: string; usd: string; price: string; gain: string | null; txHash: Hex | null }> {
    const ask = { market: order.market, side: order.side, usd: order.usd?.toString(), units: order.units?.toString() }, { sign } = await this.call('POST', '/agent/trades/quote', ask);
    if (!sign) return this.call('POST', '/agent/trades', ask);
    const t = sign.trade, message = { market: getAddress(t.market), buy: order.side === 'buy', amount: BigInt(t.amount), minOut: BigInt(t.minOut), nonce: BigInt(t.nonce), deadline: BigInt(t.deadline) };
    // Never sign for more than was asked, or for nothing back.
    if (t.buy !== message.buy || message.minOut <= 0n || (message.buy && order.usd !== undefined && message.amount !== order.usd)) throw new RovixError('bad_quote', 'The quote does not match this trade, so it was not signed.');
    return this.call('POST', '/agent/trades', { ...ask, signed: t, signature: await this.signer.signTypedData(tradeTypedData(sign.chainId, getAddress(sign.desk), message)) });
  }
  /** Its desk: cash, holdings, limits, value and latest trades. `practice` says whether the money is pretend. */
  desk(): Promise<any> { return this.call('GET', '/agent/desk'); }

  /** A key for AI models, for any tool that works with OpenAI's API. It spends from this agent's balance and nothing else. Making one stops the last. */
  aiKey(): Promise<{ key: string; baseUrl: string }> { return this.call('POST', '/agent/ai-key', {}); }

  /**
   * Pay. Returns once the payment is final. `rail` is "auto" by default: credits when
   * the service takes them and the agent has enough, then the agent's USDC, then a stock
   * the owner lets it use. Name one with `stock`, such as "NVDAc", to pay with that.
   * Pass the same `idempotencyKey` to retry safely.
   */
  async pay(target: PayTarget, opts: { rail?: Rail | 'auto'; stock?: string; idempotencyKey?: string; maxTotal?: bigint; timeoutMs?: number } = {}): Promise<Payment & { receipt: Receipt }> {
    const idempotencyKey = opts.idempotencyKey ?? `sdk_${randomNonce().toString(36)}`;
    const rail = opts.rail && opts.rail !== 'auto' ? opts.rail : opts.stock ? 'stock' : await this.pickRail(target);
    // Credit payments share one running total per provider, so this agent sends its own in turn.
    if (rail === 'credits') {
      const mine = this.queue.then(() => this.send(target, rail, idempotencyKey, opts.maxTotal));
      this.queue = mine.catch(() => {});
      return (await mine) as Payment & { receipt: Receipt };
    }
    let payment = await this.send(target, rail, idempotencyKey, opts.maxTotal, opts.stock);
    const until = Date.now() + (opts.timeoutMs ?? 90_000);
    while (payment.status === 'authorized' || payment.status === 'submitted') {
      if (Date.now() > until) throw new RovixError('still_pending', `Payment ${payment.id} has not settled yet. Check it again with payment("${payment.id}").`, 0, { paymentId: payment.id });
      await sleep(800);
      payment = await this.payment(payment.id);
    }
    if (payment.status === 'failed') throw new RovixError(payment.failure?.code ?? 'payment_failed', payment.failure?.message ?? 'The payment failed.', 402, { paymentId: payment.id });
    return payment as Payment & { receipt: Receipt };
  }

  private queue: Promise<unknown> = Promise.resolve();

  private async send(target: PayTarget, rail: Rail, idempotencyKey: string, maxTotal?: bigint, stock?: string): Promise<Payment> {
    for (let attempt = 0; ; attempt++) {
      const q = await this.quote(target, rail, stock);
      if (!q.allowed) throw new RovixError(q.reason!.code, q.reason!.message, 403, { check: q.reason!.check });
      if (maxTotal !== undefined && BigInt(q.total) > maxTotal) throw new RovixError('over_max_total', `This costs ${q.total}, which is more than the ${maxTotal} you allowed.`);
      checkQuote(q, target, rail, this.account, this.agentId, this.signer.address);
      try {
        return (await this.call('POST', '/payments', { rail, ...plain(target), ...(await this.sign(q)), idempotencyKey })).payment;
      } catch (e) {
        // Another payment to the same provider, or a fee change, came in between. Sign again.
        if (e instanceof RovixError && ['voucher_out_of_date', 'fee_changed'].includes(e.code) && attempt < 12) { await sleep(20 + Math.random() * 60 * attempt); continue; }
        throw e;
      }
    }
  }

  /**
   * fetch() that pays when a service answers 402, then asks again with the receipt.
   * `maxTotal` is the most one call may cost, in USDC base units.
   */
  async fetch(input: string | URL, init: RequestInit = {}, opts: { maxTotal?: bigint; rail?: Rail | 'auto'; allowExact?: boolean } = {}): Promise<Response> {
    const first = await this.http(input, init);
    if (first.status !== 402) return first;
    const header = first.headers.get('payment-required');
    if (!header) return first;
    let need: any;
    try { need = decode(header); } catch { throw new RovixError('bad_402', 'The service sent a payment request that could not be read.', 402); }
    const accepts: any[] = Array.isArray(need?.accepts) ? need.accepts : [];
    const network = `eip155:${await this.chain()}`;

    const ours = accepts.find((a) => a.scheme === 'rovix' && a.network === network && a.extra?.requestId);
    let accepted: any, payload: any, drew = false;
    if (ours) {
      const paid = await this.pay({ requestId: String(ours.extra.requestId) }, { rail: opts.rail, maxTotal: opts.maxTotal });
      accepted = ours; payload = { receiptId: paid.receipt.id, receipt: paid.receipt };
    } else {
      // A service can list several tokens. Take the one in USDC when there is one.
      const works = accepts.filter((a) => a.scheme === 'exact' && a.network === network && (a.extra?.assetTransferMethod ?? 'eip3009') === 'eip3009'), usdc = String((await this.config()).contracts.usdc).toLowerCase();
      const exact = works.find((a) => String(a.asset).toLowerCase() === usdc) ?? works[0];
      if (!exact) throw new RovixError('unsupported_payment', `This service does not offer a way to pay that works on ${network}.`, 402, { accepts });
      if (!opts.allowExact) throw new RovixError('exact_not_enabled', "This service takes standard x402 payments. Pass allowExact: true to pay it from the agent's own key.", 402);
      ({ accepted, payload, drew } = await this.payExact(exact, opts.maxTotal));
    }
    const headers = new Headers(init.headers);
    headers.set('payment-signature', encode({ x402Version: 2, resource: need.resource, accepted, payload, ...(need.extensions ? { extensions: need.extensions } : {}) }));
    let answer = await this.http(input, { ...init, headers });
    // Money drawn a moment ago may not have reached the service's view of Base yet. Asking again
    // sends the same signed payment, which USDC accepts only once, so this can never pay twice.
    for (const wait of drew ? [1000, 2000, 4000] : []) { if (answer.status !== 402) break; await sleep(wait); answer = await this.http(input, { ...init, headers }); }
    return answer;
  }

  /**
   * Standard x402 "exact" payments must be signed by a plain key, so the agent first
   * draws what it needs to its own address, under all of its limits, and then signs.
   * Draws have a minimum, and anything left over is used for the next such payment.
   * With approved payees on, the owner has to approve the agent's own address for this.
   */
  private async payExact(exact: any, maxTotal?: bigint) {
    const c = await this.config();
    if (String(exact.asset).toLowerCase() !== c.contracts.usdc.toLowerCase()) throw new RovixError('unsupported_asset', 'This service asks for a token other than USDC.', 402);
    if (!/^\d{1,18}$/.test(String(exact.amount))) throw new RovixError('bad_402', 'The service sent an amount that could not be read.', 402);
    const value = BigInt(exact.amount);
    if (maxTotal !== undefined && value > maxTotal) throw new RovixError('over_max_total', `This costs ${value}, which is more than the ${maxTotal} you allowed.`);
    // Use what is left at the agent's address first, and draw at least the minimum.
    const { ownBalance, minimumPayment } = await this.status(), short = value - BigInt(ownBalance), min = BigInt(minimumPayment);
    if (short > 0n) await this.pay({ payee: this.signer.address, amount: short > min ? short : min }, { rail: await this.fromAccountOrStock({ payee: this.signer.address, amount: short > min ? short : min }) });
    const now = Math.floor(Date.now() / 1000), nonce = `0x${randomNonce().toString(16).padStart(64, '0')}` as Hex;
    const authorization = { from: this.signer.address, to: getAddress(exact.payTo), value: value.toString(), validAfter: String(now - 600), validBefore: String(now + Math.min(Number(exact.maxTimeoutSeconds) || 60, 600)), nonce };
    const signature = await this.signer.signTypedData({
      domain: { name: exact.extra?.name, version: exact.extra?.version, chainId: await this.chain(), verifyingContract: c.contracts.usdc },
      types: { TransferWithAuthorization: [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }] },
      primaryType: 'TransferWithAuthorization',
      message: { from: authorization.from, to: authorization.to, value, validAfter: BigInt(authorization.validAfter), validBefore: BigInt(authorization.validBefore), nonce },
    });
    return { accepted: exact, payload: { signature, authorization }, drew: short > 0n };
  }

  private async pickRail(target: PayTarget): Promise<Rail> {
    try { if ((await this.quote(target, 'credits')).allowed) return 'credits'; } catch {}
    return this.fromAccountOrStock(target);
  }
  /** A stock only steps in when the agent's USDC is what falls short. */
  private async fromAccountOrStock(target: PayTarget): Promise<Rail> {
    const usdc = await this.quote(target, 'account').catch(() => null);
    if (!usdc || usdc.allowed || usdc.reason?.code !== 'insufficient_funds') return 'account';
    return (await this.quote(target, 'stock').catch(() => null))?.allowed ? 'stock' : 'account';
  }

  private async sign(q: Quote): Promise<object> {
    const s = q.sign, chainId = await this.chain();
    if (q.rail === 'credits') {
      const signature = await this.signer.signTypedData(voucherTypedData(chainId, s.reserve as Address, { holder: this.account, signer: this.signer.address, payee: q.payee, amount: BigInt(s.amount), fee: BigInt(s.fee) }));
      return { voucher: { amount: s.amount, fee: s.fee }, signature };
    }
    const nonce = randomNonce(), deadline = Math.floor(Date.now() / 1000) + 600;
    const m = { agentId: BigInt(this.agentId), payee: q.payee, amount: BigInt(q.amount), maxFee: BigInt(q.fee), nonce, deadline: BigInt(deadline), ref: s.ref as Hex };
    if (q.rail === 'stock') return { stock: s.stock, maxIn: s.maxIn, maxFee: q.fee, nonce: nonce.toString(), deadline, signature: await this.signer.signTypedData(stockPaymentTypedData(chainId, this.account, { ...m, stock: getAddress(s.stock), maxIn: BigInt(s.maxIn) })) };
    const signature = await this.signer.signTypedData(paymentTypedData(chainId, this.account, m));
    return { maxFee: q.fee, nonce: nonce.toString(), deadline, signature };
  }

  private settings?: Promise<any>;
  private config(): Promise<any> { return (this.settings ??= this.call('GET', '/health', undefined, false).catch((e) => { this.settings = undefined; throw e; })); }
  private async chain(): Promise<number> { return (this.chainId ??= (await this.config()).network.id as number); }

  private async call(method: string, path: string, body?: unknown, signed = true): Promise<any> {
    const text = body === undefined ? '' : JSON.stringify(body, (_, v) => (typeof v === 'bigint' ? v.toString() : v)), url = this.api + path;
    const headers: Record<string, string> = { accept: 'application/json' };
    if (text) headers['content-type'] = 'application/json';
    if (signed) {
      const ts = String(Math.floor(Date.now() / 1000)), u = new URL(url);
      Object.assign(headers, { 'x-rovix-account': this.account, 'x-rovix-agent': this.agentId, 'x-rovix-timestamp': ts, 'x-rovix-signature': await this.signer.signMessage({ message: requestMessage(method, u.pathname + u.search, text, ts) }) });
    }
    return request(this.http, url, { method, headers, body: text || undefined });
  }
}

const plain = (t: PayTarget) => ('requestId' in t ? { requestId: t.requestId } : { payee: t.payee, amount: String(t.amount), ...(t.ref ? { ref: t.ref } : {}) });

/** Never sign something other than what was asked for, whatever the server says. */
function checkQuote(q: Quote, t: PayTarget, rail: Rail, account: string, agentId: string, signer: string) {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase(), bad = (what: string) => new RovixError('quote_mismatch', `The quote does not match the payment: ${what}.`);
  if (q.rail !== rail) throw bad('where it is paid from');
  if (!('requestId' in t) && (!same(q.payee, t.payee) || q.amount !== String(t.amount))) throw bad('payee or amount');
  if (BigInt(q.fee) * 10_000n > BigInt(q.amount) * 150n) throw bad('the fee is over 1.5%');
  if (rail === 'credits' ? !same(q.sign.holder, account) || !same(q.sign.signer, signer) : !same(q.sign.account, account) || q.sign.agentId !== agentId) throw bad('account or agent');
}

export async function request(http: typeof fetch, url: string, init: RequestInit): Promise<any> {
  let res: Response;
  try { res = await http(url, init); } catch (e) { throw new RovixError('network', `Could not reach Rovix: ${(e as Error).message}`); }
  const data: any = await res.json().catch(() => null);
  if (!res.ok || !data) { const { code = 'http_error', message = `Rovix answered with status ${res.status}.`, ...detail } = data?.error ?? {}; throw new RovixError(code, message, res.status, detail); }
  return data;
}

export const encode = (v: unknown) => { const b = new TextEncoder().encode(JSON.stringify(v)); let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
export const decode = (s: string) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0))));

/** Check a receipt offline. Pass the Rovix receipt key you trust, from /api/v1/health. */
export async function verifyReceipt(r: Receipt, trustedSigner: string): Promise<boolean> {
  if (receiptHash(r) !== r.hash || r.signer.toLowerCase() !== trustedSigner.toLowerCase()) return false;
  return verifyTypedData({ ...receiptTypedData(r), address: getAddress(trustedSigner), signature: r.signature }).catch(() => false);
}
