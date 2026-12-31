import { getAddress, verifyTypedData, type Address, type Hex } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { paymentTypedData, receiptHash, receiptTypedData, requestMessage, sharePaymentTypedData, stockPaymentTypedData, tradeTypedData, voucherTypedData, type Receipt } from './protocol';
import { RovixError } from './errors';
import { VENICE, askPrivate, listPrivate, readCredit, type PrivateAnswer, type PrivateCredit, type PrivateMessage, type PrivateModel } from './private';

/** What pays: the agent's USDC, its credits, or a tokenized stock the owner lets it use. */
export type Rail = 'account' | 'credits' | 'stock';
/** Stocks live in the account's vault. 'stock' alone is the older way, straight from the account. */
type Path = Rail | 'shares';
export interface PayOptions {
  rail?: Rail | 'auto';
  /** One stock to pay with, such as "NVDAc". */
  stock?: string;
  /** Stocks to pay with, the one to use first at the front. The first that covers the bill is used. */
  stocks?: string[];
  /** True to pay only in the stock itself, false to always sell it for USDC. Left out, the payee's choice decides. */
  inStock?: boolean;
  idempotencyKey?: string; maxTotal?: bigint; timeoutMs?: number;
}
/** `allowExact` lets the agent pay standard x402 services from its own key. */
export type FetchOptions = Omit<PayOptions, 'idempotencyKey'> & { allowExact?: boolean; /** Told what a call cost, once it is paid. Waits a few seconds for the receipt. */ onPaid?: (p: Paid) => void };
/** What one call cost, who was paid, and where the money came from. In USDC base units. */
export interface Paid {
  amount: string; payee: Address; url: string | null; receiptId: string | null;
  /** The money moved to the agent's own wallet for this call, where a service takes only standard x402. */
  topUp: Payment | null;
  /** USDC left in the agent's own wallet, used first for the next such call. */
  left: string | null;
}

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
  stock: { symbol: string; address: Address; spent: string | null; /** Whether the payee got the stock itself. */ inStock: boolean } | null;
  failure: { code: string; message: string } | null; txHash: Hex | null; receipt: Receipt | null; createdAt: string; settledAt: string | null;
}
export interface Quote {
  rail: Rail | 'shares'; payee: Address; amount: string; fee: string; feeBps: number; total: string; requestId: string | null;
  allowed: boolean; reason: { check: string; code: string; message: string } | null; sign: Record<string, any>;
}
export type PayTarget = { requestId: string } | { payee: string; amount: string | bigint; ref?: Hex };

export { RovixError };

const TRANSFER_WITH_AUTHORIZATION = { TransferWithAuthorization: [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }] } as const;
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
  quote(target: PayTarget, rail: Path = 'account', how: string | Pick<PayOptions, 'stock' | 'stocks' | 'inStock'> = {}): Promise<Quote> { return this.call('POST', '/quotes', { rail, ...choice(how), ...plain(target) }); }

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
   * the owner lets it use. Name one with `stock`, or several in order with `stocks`, to pay with
   * those. A payee that takes the stock gets the stock. Any other gets USDC from selling just enough.
   * Pass the same `idempotencyKey` to retry safely.
   */
  async pay(target: PayTarget, opts: PayOptions = {}): Promise<Payment & { receipt: Receipt }> {
    const idempotencyKey = opts.idempotencyKey ?? `sdk_${randomNonce().toString(36)}`;
    const wantsStock = opts.rail === 'stock' || !!opts.stock || !!opts.stocks?.length || opts.inStock !== undefined;
    const rail: Path = wantsStock ? await this.fromStock(target, opts) : opts.rail && opts.rail !== 'auto' ? opts.rail : await this.pickRail(target);
    // Credit payments share one running total per provider, so this agent sends its own in turn.
    if (rail === 'credits') {
      const mine = this.queue.then(() => this.send(target, rail, idempotencyKey, opts));
      this.queue = mine.catch(() => {});
      return (await mine) as Payment & { receipt: Receipt };
    }
    let payment = await this.send(target, rail, idempotencyKey, opts);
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

  private async send(target: PayTarget, rail: Path, idempotencyKey: string, opts: PayOptions): Promise<Payment> {
    const { maxTotal } = opts;
    for (let attempt = 0; ; attempt++) {
      const q = await this.quote(target, rail, opts);
      if (!q.allowed) throw new RovixError(q.reason!.code, q.reason!.message, 403, { check: q.reason!.check });
      if (maxTotal !== undefined && BigInt(q.total) > maxTotal) throw new RovixError('over_max_total', `This costs ${q.total}, which is more than the ${maxTotal} you allowed.`);
      checkQuote(q, target, rail, this.account, this.agentId, this.signer.address, opts);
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
  async fetch(input: string | URL, init: RequestInit = {}, opts: FetchOptions = {}): Promise<Response> {
    const first = await this.http(input, init);
    if (first.status !== 402) return first;
    const header = first.headers.get('payment-required');
    if (!header) return first;
    let need: any;
    try { need = decode(header); } catch { throw new RovixError('bad_402', 'The service sent a payment request that could not be read.', 402); }
    const { proof, drew, paid } = await this.answer(need, opts), headers = new Headers(init.headers);
    headers.set('payment-signature', encode(proof));
    let answer = await this.http(input, { ...init, headers });
    // Money drawn a moment ago may not have reached the service's view of Base yet. Asking again
    // sends the same signed payment, which USDC accepts only once, so this can never pay twice.
    for (const wait of drew ? [1000, 2000, 4000] : []) { if (answer.status !== 402) break; await sleep(wait); answer = await this.http(input, { ...init, headers }); }
    if (answer.status !== 402) await this.report(paid, String(input), () => decode(answer.headers.get('payment-response') ?? answer.headers.get('x-payment-response') ?? ''), opts);
    return answer;
  }

  /**
   * Call a tool on an MCP server, and pay if it asks for payment. `client` is anything with the
   * official SDK's `callTool`. The same options as `fetch` apply, and standard x402 tools work too.
   */
  async callTool<T extends { isError?: boolean; structuredContent?: any; content?: any; _meta?: any }>(client: { callTool(p: any): Promise<T> }, params: { name: string; arguments?: Record<string, unknown>; _meta?: Record<string, unknown> }, opts: FetchOptions = {}): Promise<T> {
    const first = await client.callTool(params), need = asked(first);
    if (!need) return first;
    const { proof, drew, paid } = await this.answer(need, opts), again = () => client.callTool({ ...params, _meta: { ...params._meta, 'x402/payment': proof } });
    let answer = await again();
    for (const wait of drew ? [1000, 2000, 4000] : []) { if (!asked(answer)) break; await sleep(wait); answer = await again(); }
    if (!asked(answer)) await this.report(paid, String(need.resource?.url ?? ''), () => answer._meta?.['x402/payment-response'], opts);
    return answer;
  }

  /** Tells Rovix which service a payment from the agent's own wallet was for, so its owner sees a name and gets a receipt. Never stops the call. */
  private async report(paid: Paid, url: string, said: () => any, opts: FetchOptions) {
    paid.url = /^https?:\/\//.test(url) ? url : null;
    if (!paid.receiptId && paid.url) {
      let tx: unknown; try { tx = said()?.transaction; } catch {}
      const body = { payee: paid.payee, amount: paid.amount, url: paid.url, wait: !!opts.onPaid, ...(typeof tx === 'string' && /^0x[0-9a-fA-F]{64}$/.test(tx) ? { txHash: tx } : {}) };
      const told = await Promise.race([this.call('POST', '/agent/purchases', body).catch(() => null), sleep(opts.onPaid ? 15_000 : 3_000)]) as any;
      paid.receiptId = told?.purchase?.receiptId ?? null;
    }
    opts.onPaid?.(paid);
  }

  /**
   * Send what is left in the agent's own wallet back to its owner's account. Costs the agent no gas.
   * Returns the amount, and the transaction.
   */
  async returnChange(): Promise<{ returned: string; status: 'settled' | 'submitted'; txHash: Hex }> {
    const { amount, to, usdc } = await this.call('GET', '/agent/change'), known = (await this.config()).contracts.usdc;
    // The money can only go to the account this agent belongs to, in the token it already knows.
    if (getAddress(to) !== this.account || getAddress(usdc.address) !== getAddress(known)) throw new RovixError('bad_quote', 'Rovix asked for the change to go somewhere else, so it was not signed.');
    if (BigInt(amount) < 10_000n) throw new RovixError('no_change', 'There is nothing to send back.');
    const now = Math.floor(Date.now() / 1000), nonce = `0x${randomNonce().toString(16).padStart(64, '0')}` as Hex, m = { from: this.signer.address, to: this.account, value: BigInt(amount), validAfter: BigInt(now - 600), validBefore: BigInt(now + 600), nonce };
    const signature = await this.signer.signTypedData({ domain: { name: usdc.name, version: usdc.version, chainId: await this.chain(), verifyingContract: getAddress(known) }, types: TRANSFER_WITH_AUTHORIZATION, primaryType: 'TransferWithAuthorization', message: m });
    return this.call('POST', '/agent/change', { value: m.value, validAfter: m.validAfter, validBefore: m.validBefore, nonce, signature });
  }

  private listed?: { at: number; models: PrivateModel[] };
  /** The private AI models this agent can ask, from Venice. */
  async privateModels(): Promise<PrivateModel[]> {
    if (!this.listed || Date.now() - this.listed.at > 300_000) this.listed = { at: Date.now(), models: await listPrivate(this.http) };
    if (!this.listed.models.length) { this.listed = undefined; throw new RovixError('no_private_models', 'Venice lists no private models right now.'); }
    return this.listed.models;
  }
  /** What this agent has left at Venice. */
  privateCredit(): Promise<PrivateCredit> { return readCredit(this.http, this.signer); }

  /**
   * Ask a private model. Uses credit bought with `buyPrivateCredit()`, and never buys any itself:
   * without credit it throws `credit_needed`. The question goes straight to Venice, not to Rovix.
   */
  async askPrivate(question: string | PrivateMessage[], opts: { model?: string; maxTokens?: number } = {}): Promise<PrivateAnswer> {
    const all = await this.privateModels(), model = opts.model ? all.find((m) => m.id === opts.model) : all.find((m) => m.isDefault);
    if (!model && !opts.model) throw new RovixError('choose_model', `Choose a model by name: ${all.map((m) => m.id).join(', ')}.`);
    if (!model) throw new RovixError('not_private', `${opts.model} is not one of Venice's private models, so nothing was sent. Private ones: ${all.map((m) => m.id).join(', ')}.`);
    return askPrivate(this.http, this.signer, model, typeof question === 'string' ? [{ role: 'user', content: question }] : question, opts.maxTokens ?? 2000);
  }

  private buying?: Promise<PrivateCredit & { paid: Paid | null }>;
  private unsure = 0;
  /**
   * Buy credit at Venice for private AI: the least it sells, which is $5, under all of this agent's
   * limits and from USDC or a stock. Credit cannot be sent back. With credit already there
   * it buys nothing, unless `more` is true. `maxTotal` is the most it may cost, $5 if left out.
   */
  buyPrivateCredit(opts: Omit<FetchOptions, 'allowExact' | 'onPaid'> & { more?: boolean } = {}): Promise<PrivateCredit & { paid: Paid | null }> {
    // Asked twice at once, bought once.
    return (this.buying ??= this.buyCredit(opts).finally(() => { this.buying = undefined; }));
  }
  private async buyCredit({ more, ...opts }: Omit<FetchOptions, 'allowExact' | 'onPaid'> & { more?: boolean }): Promise<PrivateCredit & { paid: Paid | null }> {
    const before = await this.privateCredit();
    if (before.ready && !more) return { ...before, paid: null };
    const unsure = () => new RovixError('credit_unsure', 'The payment to Venice was signed, but Venice has not shown the credit yet. Check the credit again in ten minutes, and do not buy more before then.');
    if (Date.now() < this.unsure) throw unsure();
    const url = `${VENICE}/x402/top-up`, unreachable = (e: unknown) => new RovixError('venice_unreachable', `Venice could not be reached, and nothing was paid: ${(e as Error).message}`);
    const first = await this.http(url, { method: 'POST' }).catch((e) => { throw unreachable(e); });
    let need: any; try { const h = first.headers.get('payment-required'); need = h ? decode(h) : await first.json(); } catch {}
    if (first.status !== 402 || !Array.isArray(need?.accepts)) throw new RovixError('venice_error', `Venice did not say how to pay (status ${first.status}). Nothing was paid.`, first.status);
    const { proof, drew, paid } = await this.answer(need, { ...opts, maxTotal: opts.maxTotal ?? 5_000_000n, allowExact: true });

    // From here on the payment is signed. The same one is sent each time, and USDC takes it only once.
    let answer: Response | undefined, refused = '';
    for (const wait of [0, ...(drew ? [1000, 2000, 4000, 6000] : [])]) {
      if (wait) await sleep(wait);
      answer = await this.http(url, { method: 'POST', headers: { 'payment-signature': encode(proof) } }).catch(() => undefined);
      if (!answer || ![400, 402].includes(answer.status)) break;
      const b: any = await answer.clone().json().catch(() => null); refused = String(b?.details ?? b?.error?.message ?? b?.error ?? b?.code ?? '').replace(/\s+/g, ' ').slice(0, 200);
    }
    let after: PrivateCredit | undefined;
    for (const wait of answer && [400, 402].includes(answer.status) ? [0] : [0, 1000, 2000, 3000]) {
      if (wait) await sleep(wait);
      after = await this.privateCredit().catch(() => undefined);
      if (after && after.balance > before.balance) break;
    }
    if (!after || after.balance <= before.balance) {
      // Whatever Venice said, it holds a signed payment for a few minutes. Nothing more is signed until that has run out.
      this.unsure = Date.now() + 660_000;
      if (answer && [400, 402].includes(answer.status)) throw new RovixError('credit_refused', `Venice did not take the payment${refused ? `: ${refused}` : ''}. The money should still be in this agent's own wallet. Wait ten minutes before trying again.`, answer.status);
      throw unsure();
    }
    await this.report(paid, url, () => decode(answer?.headers.get('payment-response') ?? answer?.headers.get('x-payment-response') ?? ''), { ...opts, onPaid: () => {} });
    return { ...after, paid };
  }

  /** Pays what a 402 asks for, and returns the proof to send back. */
  private async answer(need: any, opts: FetchOptions): Promise<{ proof: object; drew: boolean; paid: Paid }> {
    const accepts: any[] = Array.isArray(need?.accepts) ? need.accepts : [];
    const network = `eip155:${await this.chain()}`;

    const ours = accepts.find((a) => a.scheme === 'rovix' && a.network === network && a.extra?.requestId);
    let accepted: any, payload: any, drew = false, paid: Paid;
    if (ours) {
      const { allowExact: _, onPaid: __, ...how } = opts, p = await this.pay({ requestId: String(ours.extra.requestId) }, how);
      accepted = ours; payload = { receiptId: p.receipt.id, receipt: p.receipt }; paid = { amount: p.total, payee: p.payee, url: null, receiptId: p.receipt.id, topUp: null, left: null };
    } else {
      // A service can list several tokens. Take the one in USDC when there is one.
      const works = accepts.filter((a) => a.scheme === 'exact' && a.network === network && (a.extra?.assetTransferMethod ?? 'eip3009') === 'eip3009'), usdc = String((await this.config()).contracts.usdc).toLowerCase();
      const exact = works.find((a) => String(a.asset).toLowerCase() === usdc) ?? works[0];
      if (!exact) throw new RovixError('unsupported_payment', `This service does not offer a way to pay that works on ${network}.`, 402, { accepts });
      if (!opts.allowExact) throw new RovixError('exact_not_enabled', "This service takes standard x402 payments. Pass allowExact: true to pay it from the agent's own key.", 402);
      ({ accepted, payload, paid } = await this.payExact(exact, opts)); drew = !!paid.topUp;
    }
    return { proof: { x402Version: 2, resource: need.resource, accepted, payload, ...(need.extensions ? { extensions: need.extensions } : {}) }, drew, paid };
  }

  /**
   * Standard x402 "exact" payments must be signed by a plain key, so the agent first
   * draws what it needs to its own address, under all of its limits, and then signs.
   * A draw covers a few calls, or less where the agent's limits are small, and what is left over is
   * used first for the next such payment. `returnChange()` sends it back.
   * With approved payees on, the owner has to approve the agent's own address for this.
   */
  private async payExact(exact: any, opts: PayOptions) {
    const { maxTotal } = opts;
    const c = await this.config();
    if (String(exact.asset).toLowerCase() !== c.contracts.usdc.toLowerCase()) throw new RovixError('unsupported_asset', 'This service asks for a token other than USDC.', 402);
    if (!/^\d{1,18}$/.test(String(exact.amount))) throw new RovixError('bad_402', 'The service sent an amount that could not be read.', 402);
    const value = BigInt(exact.amount);
    if (maxTotal !== undefined && value > maxTotal) throw new RovixError('over_max_total', `This costs ${value}, which is more than the ${maxTotal} you allowed.`);
    // Use what is left at the agent's address first, and draw at least the minimum.
    const { ownBalance, minimumPayment, minimumSale } = await this.status(), short = value - BigInt(ownBalance); let topUp: Payment | null = null;
    if (short > 0n) {
      const draw = (least: string | undefined) => { const min = BigInt(least ?? minimumPayment); return { payee: this.signer.address, amount: short > min ? short : min }; }, order = { stock: opts.stock, stocks: opts.stocks };
      const chosen = opts.rail === 'stock' || !!opts.stock || !!opts.stocks?.length, sale = draw(minimumSale);
      const sells = async () => (await this.quote(sale, await this.fromStock(sale, order), order).catch(() => null))?.allowed;
      if (chosen || ((await this.quote(draw(minimumPayment), 'account').catch(() => null))?.reason?.code === 'insufficient_funds' && (await sells()))) topUp = await this.pay(sale, { ...order, rail: 'stock' });
      else topUp = await this.pay(draw(minimumPayment), { rail: 'account' });
    }
    const now = Math.floor(Date.now() / 1000), nonce = `0x${randomNonce().toString(16).padStart(64, '0')}` as Hex;
    const authorization = { from: this.signer.address, to: getAddress(exact.payTo), value: value.toString(), validAfter: String(now - 600), validBefore: String(now + Math.min(Number(exact.maxTimeoutSeconds) || 60, 600)), nonce };
    const signature = await this.signer.signTypedData({
      domain: { name: exact.extra?.name, version: exact.extra?.version, chainId: await this.chain(), verifyingContract: c.contracts.usdc },
      types: TRANSFER_WITH_AUTHORIZATION,
      primaryType: 'TransferWithAuthorization',
      message: { from: authorization.from, to: authorization.to, value, validAfter: BigInt(authorization.validAfter), validBefore: BigInt(authorization.validBefore), nonce },
    });
    return { accepted: exact, payload: { signature, authorization }, paid: { amount: value.toString(), payee: authorization.to, url: null, receiptId: null, topUp, left: (BigInt(ownBalance) + BigInt(topUp?.amount ?? 0) - value).toString() } };
  }

  private async pickRail(target: PayTarget): Promise<Path> {
    try { if ((await this.quote(target, 'credits')).allowed) return 'credits'; } catch {}
    return this.fromAccountOrStock(target);
  }
  /** A stock only steps in when the agent's USDC is what falls short. */
  private async fromAccountOrStock(target: PayTarget): Promise<Path> {
    const usdc = await this.quote(target, 'account').catch(() => null);
    if (!usdc || usdc.allowed || usdc.reason?.code !== 'insufficient_funds') return 'account';
    for (const rail of ['shares', 'stock'] as const) if ((await this.quote(target, rail).catch(() => null))?.allowed) return rail;
    return 'account';
  }
  /** The vault, unless only the account itself holds a stock that will do. */
  private async fromStock(target: PayTarget, how: PayOptions): Promise<Path> {
    const vault = await this.quote(target, 'shares', how).then((q) => q.allowed, () => false);
    if (vault || how.inStock || (how.stocks?.length ?? 0) > 1) return 'shares';
    return (await this.quote(target, 'stock', { stock: how.stock ?? how.stocks?.[0] }).then((q) => q.allowed, () => false)) ? 'stock' : 'shares';
  }

  private async sign(q: Quote): Promise<object> {
    const s = q.sign, chainId = await this.chain();
    if (q.rail === 'credits') {
      const signature = await this.signer.signTypedData(voucherTypedData(chainId, s.reserve as Address, { holder: this.account, signer: this.signer.address, payee: q.payee, amount: BigInt(s.amount), fee: BigInt(s.fee) }));
      return { voucher: { amount: s.amount, fee: s.fee }, signature };
    }
    const nonce = randomNonce(), deadline = Math.floor(Date.now() / 1000) + 600;
    const m = { agentId: BigInt(this.agentId), payee: q.payee, amount: BigInt(q.amount), maxFee: BigInt(q.fee), nonce, deadline: BigInt(deadline), ref: s.ref as Hex };
    if (q.rail === 'shares') return { stock: s.stock, maxIn: s.maxIn, inStock: s.inStock, maxFee: q.fee, nonce: nonce.toString(), deadline, signature: await this.signer.signTypedData(sharePaymentTypedData(chainId, getAddress(s.vault), { ...m, stock: getAddress(s.stock), maxIn: BigInt(s.maxIn), inStock: s.inStock })) };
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

const choice = (h: string | Pick<PayOptions, 'stock' | 'stocks' | 'inStock'>) => (typeof h === 'string' ? { stock: h } : { ...(h.stock ? { stock: h.stock } : {}), ...(h.stocks?.length ? { stocks: h.stocks } : {}), ...(h.inStock !== undefined ? { inStock: h.inStock } : {}) });
/** The 402 inside a tool's answer, if that is what it is. */
function asked(r: any): any {
  if (!r?.isError) return null; const ok = (x: any) => (x?.x402Version && Array.isArray(x.accepts) ? x : null); if (ok(r.structuredContent)) return r.structuredContent;
  try { return ok(JSON.parse(r.content?.[0]?.text)); } catch { return null; }
}
const plain = (t: PayTarget) => ('requestId' in t ? { requestId: t.requestId } : { payee: t.payee, amount: String(t.amount), ...(t.ref ? { ref: t.ref } : {}) });

/** Never sign something other than what was asked for, whatever the server says. */
function checkQuote(q: Quote, t: PayTarget, rail: Path, account: string, agentId: string, signer: string, how: PayOptions) {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase(), bad = (what: string) => new RovixError('quote_mismatch', `The quote does not match the payment: ${what}.`);
  if (q.rail !== rail) throw bad('where it is paid from');
  if (!('requestId' in t) && (!same(q.payee, t.payee) || q.amount !== String(t.amount))) throw bad('payee or amount');
  if (BigInt(q.fee) * 10_000n > BigInt(q.amount) * 150n) throw bad('the fee is over 1.5%');
  if (rail === 'credits' ? !same(q.sign.holder, account) || !same(q.sign.signer, signer) : !same(q.sign.account, account) || q.sign.agentId !== agentId) throw bad('account or agent');
  const wanted = how.stocks?.length ? how.stocks : how.stock ? [how.stock] : null;
  if ((rail === 'shares' || rail === 'stock') && wanted && !wanted.some((w) => same(w, q.sign.symbol) || same(w, q.sign.stock))) throw bad('which stock');
  if (rail === 'shares' && (typeof q.sign.inStock !== 'boolean' || (how.inStock !== undefined && q.sign.inStock !== how.inStock))) throw bad('how the stock is used');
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
