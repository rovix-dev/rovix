import type { Address } from 'viem';

/**
 * The spending rules. Pure, so the API, the tests and the machine on the homepage all
 * run this same code. RovixAccount enforces the money limits again on chain.
 */
export type CheckId =
  | 'agent' | 'credentials' | 'owner' | 'funds' | 'reserved' | 'per_payment' | 'daily' | 'monthly' | 'destination' | 'category' | 'status';

export type Decision = { ok: true } | { ok: false; check: CheckId; code: string; message: string };

export interface PolicyState {
  status: 'active' | 'suspended' | 'disabled';
  frozen: boolean;
  hold: string | null;
  signatureValid: boolean;
  /** Money set aside for the agent, before reservations. */
  allocated: bigint;
  reserved: bigint;
  perPayment: bigint;
  daily: bigint;
  monthly: bigint;
  spentToday: bigint;
  spentThisMonth: bigint;
  approvedPayeesOnly: boolean;
  payeeApproved: boolean;
  categories: string[] | null;
}

export interface Spend { payee?: Address | string; category?: string | null; amount: bigint; fee: bigint }

const no = (check: CheckId, code: string, message: string): Decision => ({ ok: false, check, code, message });

export function evaluate(s: PolicyState, p: Spend): Decision {
  const total = p.amount + p.fee;
  if (!s.signatureValid) return no('credentials', 'bad_signature', "The signature does not match this agent's key.");
  if (s.status === 'disabled') return no('status', 'agent_disabled', 'This agent has been closed.');
  if (s.status === 'suspended') return no('status', 'agent_suspended', 'This agent is suspended. The account owner can resume it.');
  if (s.frozen) return no('status', 'account_frozen', 'The owner has frozen this account.');
  if (s.hold) return no('status', 'account_on_hold', `Payments are on hold: ${s.hold}`);
  if (p.amount <= 0n) return no('per_payment', 'invalid_amount', 'The amount must be more than zero.');
  if (total > s.perPayment) return no('per_payment', 'over_payment_limit', 'This is more than the agent may spend in one payment.');
  if (s.spentToday + total > s.daily) return no('daily', 'over_daily_budget', "This would go over the agent's daily budget.");
  if (s.spentThisMonth + total > s.monthly) return no('monthly', 'over_monthly_budget', "This would go over the agent's 30-day budget.");
  if (s.approvedPayeesOnly && !s.payeeApproved) return no('destination', 'payee_not_approved', 'The owner has not approved this payee.');
  if (s.categories && (!p.category || !s.categories.includes(p.category))) return no('category', 'category_not_allowed', 'The owner has not allowed this type of service.');
  if (total > s.allocated + s.reserved) return no('funds', 'insufficient_funds', 'The agent does not have enough money set aside.');
  if (total > s.allocated) return no('reserved', 'funds_reserved', "The rest of the agent's money is held for payments in progress.");
  return { ok: true };
}

/** Budget windows match RovixAccount: UTC days, and fixed 30-day periods. */
export const DAY = 86_400, MONTH = 30 * DAY;
export const windowStart = (now: number, size: number) => Math.floor(now / size) * size;

export const CATEGORIES = ['models', 'apis', 'data', 'research', 'compute', 'storage', 'infrastructure', 'tools', 'software', 'agents'] as const;
export type Category = (typeof CATEGORIES)[number];
export const CATEGORY_NAMES: Record<Category, string> = {
  models: 'AI models', apis: 'APIs', data: 'Data', research: 'Research', compute: 'Compute', storage: 'Storage',
  infrastructure: 'Cloud infrastructure', tools: 'MCP tools', software: 'Software', agents: 'Other agents',
};
