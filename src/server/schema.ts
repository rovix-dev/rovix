/**
 * Database schema, applied in order on first use. Rules that protect money live in the
 * database itself, so no code path can skip them:
 *   - every ledger entry balances to zero
 *   - no ledger account can pass zero into the wrong sign
 *   - ledger entries can be added, never edited or deleted
 */
export const MIGRATIONS: string[] = [
  /* 1 */ `
  create table developers (
    id text primary key, wallet text not null unique, created_at timestamptz not null default now()
  );
  create table accounts (
    address text primary key, developer_id text not null unique references developers(id), owner text not null,
    frozen boolean not null default false, hold text, opened_block bigint not null, opened_tx text not null,
    reconciled_at timestamptz, created_at timestamptz not null default now()
  );
  create table agents (
    id text primary key, account text not null references accounts(address), chain_id_num bigint not null, signer text not null,
    name text not null, purpose text not null default '', status text not null default 'active' check (status in ('active','suspended','disabled')),
    held boolean not null default false, per_payment bigint not null default 0, daily bigint not null default 0, monthly bigint not null default 0,
    approved_only boolean not null default false, categories text[], created_at timestamptz not null default now(),
    unique (account, chain_id_num)
  );
  create index on agents (signer);
  create table agent_payees (agent_id text not null references agents(id), address text not null, label text, primary key (agent_id, address));

  create table ledger_accounts (
    id text primary key, side text not null check (side in ('debit','credit')), owner text, balance bigint not null default 0,
    constraint never_past_zero check (case when side = 'debit' then balance >= 0 else balance <= 0 end)
  );
  create index on ledger_accounts (owner);
  create table ledger_entries (
    id bigint generated always as identity primary key, type text not null, account text, agent_id text, payment_id text,
    tx_hash text, memo text, reverses bigint references ledger_entries(id), created_at timestamptz not null default now()
  );
  create index on ledger_entries (account, id desc);
  create index on ledger_entries (payment_id);
  create table ledger_lines (
    entry_id bigint not null references ledger_entries(id), ledger_account text not null references ledger_accounts(id),
    amount bigint not null check (amount <> 0), primary key (entry_id, ledger_account)
  );
  create index on ledger_lines (ledger_account);

  create function ledger_apply() returns trigger language plpgsql as $$
  begin update ledger_accounts set balance = balance + new.amount where id = new.ledger_account; return new; end $$;
  create trigger ledger_apply after insert on ledger_lines for each row execute function ledger_apply();

  create function ledger_balanced() returns trigger language plpgsql as $$
  begin
    if (select sum(amount) from ledger_lines where entry_id = new.entry_id) <> 0 then raise exception 'ledger entry % does not balance', new.entry_id; end if;
    return null;
  end $$;
  create constraint trigger ledger_balanced after insert on ledger_lines deferrable initially deferred for each row execute function ledger_balanced();

  create function ledger_append_only() returns trigger language plpgsql as $$ begin raise exception 'the ledger is append only'; end $$;
  create trigger no_edit before update or delete on ledger_entries for each row execute function ledger_append_only();
  create trigger no_edit before update or delete on ledger_lines for each row execute function ledger_append_only();
  create trigger no_truncate before truncate on ledger_entries for each statement execute function ledger_append_only();
  create trigger no_truncate before truncate on ledger_lines for each statement execute function ledger_append_only();

  create table chain_state (key text primary key, value bigint not null);
  create table chain_events (
    tx_hash text not null, log_index int not null, block bigint not null, address text not null, name text not null, args jsonb not null,
    primary key (tx_hash, log_index)
  );

  create table providers (
    id text primary key, developer_id text not null unique references developers(id), name text not null, website text, payout text not null,
    created_at timestamptz not null default now()
  );
  create index on providers (payout);
  create table services (
    id text primary key, provider_id text not null references providers(id), name text not null, description text not null default '',
    category text not null, url text, pricing text not null check (pricing in ('fixed','metered')), unit_price bigint not null check (unit_price > 0),
    unit text not null default 'request', accepts_credits boolean not null default true, listed boolean not null default true,
    active boolean not null default true, created_at timestamptz not null default now()
  );
  create table payment_requests (
    id text primary key, service_id text not null references services(id), quantity numeric(38,6) not null default 1, amount bigint not null check (amount > 0),
    memo text, status text not null default 'open' check (status in ('open','paid')), payment_id text, expires_at timestamptz not null, created_at timestamptz not null default now()
  );

  create table payments (
    id text primary key, rail text not null check (rail in ('account','credits')), account text not null references accounts(address), agent_id text not null references agents(id),
    signer text not null, payee text not null, service_id text references services(id), request_id text references payment_requests(id), category text,
    amount bigint not null check (amount > 0), fee bigint not null check (fee >= 0), max_fee bigint not null, nonce numeric(78,0), deadline bigint, ref text not null, signature text,
    status text not null check (status in ('authorized','submitted','settled','accepted','failed','refunded')), direct boolean not null default false,
    failure_code text, failure text, tx_hash text, idempotency_key text, refunded bigint not null default 0,
    created_at timestamptz not null default now(), settled_at timestamptz
  );
  create unique index payments_nonce on payments (agent_id, nonce) where nonce is not null;
  create unique index payments_idem on payments (agent_id, idempotency_key) where idempotency_key is not null;
  create index on payments (account, created_at desc);
  create index on payments (agent_id, created_at);
  create index on payments (payee, created_at desc);
  create index on payments (status) where status in ('authorized','submitted','accepted');

  create table vouchers (
    account text not null, signer text not null, payee text not null, signed_amount bigint not null default 0, signed_fee bigint not null default 0,
    signature text, due_amount bigint not null default 0, due_fee bigint not null default 0, claimed_amount bigint not null default 0, claimed_fee bigint not null default 0,
    collect_requested boolean not null default false, updated_at timestamptz not null default now(), primary key (account, signer, payee)
  );
  create table credit_releases (account text not null, signer text not null, amount bigint not null, release_at timestamptz not null, primary key (account, signer));

  create table settlement_txs (
    hash text primary key, kind text not null, raw text not null, payload jsonb not null, status text not null default 'sent' check (status in ('sent','mined','dropped')),
    created_at timestamptz not null default now()
  );
  create table receipts (
    id text primary key, payment_id text not null unique references payments(id), data jsonb not null, hash text not null, batch int, position int,
    consumed_at timestamptz, consumed_by text, created_at timestamptz not null default now()
  );
  create index on receipts (batch, position);
  create table refunds (
    id text primary key, payment_id text not null references payments(id), amount bigint not null, fee bigint not null default 0, tx_hash text unique, reason text, created_at timestamptz not null default now()
  );

  create table api_keys (
    id text primary key, developer_id text not null references developers(id), name text not null, hint text not null, hash text not null unique,
    scopes text[] not null, created_at timestamptz not null default now(), last_used_at timestamptz, revoked_at timestamptz
  );
  create table sessions (hash text primary key, developer_id text not null references developers(id), expires_at timestamptz not null, created_at timestamptz not null default now());
  create table auth_nonces (nonce text primary key, expires_at timestamptz not null);
  create table rate_limits (key text primary key, window_start bigint not null, hits int not null);
  create table leases (name text primary key, holder text not null, until timestamptz not null);
  create table audit_log (
    id bigint generated always as identity primary key, developer_id text, actor text not null, action text not null, detail jsonb not null default '{}', created_at timestamptz not null default now()
  );
  create index on audit_log (developer_id, id desc);
  create table reconciliations (
    id bigint generated always as identity primary key, scope text not null, ok boolean not null, block bigint not null, detail jsonb not null, created_at timestamptz not null default now()
  );
  create index on reconciliations (scope, id desc);
  create table token_snapshots (wallet text not null, taken_at timestamptz not null default now(), balance numeric(78,0) not null, primary key (wallet, taken_at));
  `,
  /* 2 */ `
  alter table agents add column models boolean not null default false;
  alter table payments drop constraint payments_rail_check;
  alter table payments add constraint payments_rail_check check (rail in ('account','credits','stock','models'));
  alter table payments add column stock text, add column max_in numeric(78,0), add column stock_spent numeric(78,0);

  -- One key per agent for AI models. It can only ever spend on models.
  create table agent_keys (
    id text primary key, agent_id text not null references agents(id), hint text not null, hash text not null unique,
    created_at timestamptz not null default now(), last_used_at timestamptz, revoked_at timestamptz
  );
  create index on agent_keys (agent_id) where revoked_at is null;

  -- One row per AI call. Never the prompt or the answer, only what is needed to bill it.
  create table ai_calls (
    id text primary key, account text not null references accounts(address), agent_id text not null references agents(id), asked text not null, model text not null,
    input_tokens int not null default 0, output_tokens int not null default 0, held bigint not null default 0 check (held >= 0), price bigint not null default 0 check (price >= 0), fee bigint not null default 0,
    status text not null default 'open' check (status in ('open','done','failed','written_off')), charge_id text references payments(id), created_at timestamptz not null default now(), finished_at timestamptz
  );
  create index on ai_calls (agent_id, created_at desc);
  create index on ai_calls (account, created_at desc);
  create index on ai_calls (agent_id) where charge_id is null and status in ('open','done');

  -- AI calls get receipts too, so a receipt no longer has to belong to a payment.
  alter table receipts drop constraint receipts_payment_id_fkey;
  `,
  /* 3 */ `
  -- Apps an owner has connected, such as Claude or ChatGPT. They can look, and pause an agent. They can never pay.
  create table oauth_clients (id text primary key, name text not null, redirect_uris text[] not null, created_at timestamptz not null default now());
  create table oauth_grants (
    id text primary key, developer_id text not null references developers(id), client_id text not null references oauth_clients(id), created_at timestamptz not null default now(), last_used_at timestamptz, revoked_at timestamptz
  );
  create index on oauth_grants (developer_id) where revoked_at is null;
  create table oauth_codes (hash text primary key, grant_id text not null references oauth_grants(id), redirect_uri text not null, challenge text not null, expires_at timestamptz not null);
  create table oauth_tokens (hash text primary key, grant_id text not null references oauth_grants(id), kind text not null check (kind in ('access','refresh')), expires_at timestamptz not null, used_at timestamptz);
  create index on oauth_tokens (grant_id);

  -- An agent its owner has made public in the ERC-8004 registry, and one statement for each day it did something.
  create table identities (agent_id text primary key references agents(id), number bigint not null unique, tx_hash text not null, created_at timestamptz not null default now());
  create table statements (
    id text primary key, agent_id text not null references identities(agent_id), day date not null, body text not null, hash text not null, receipts int not null, sent_at timestamptz, tries int not null default 0, tx_hash text, created_at timestamptz not null default now(), unique (agent_id, day)
  );
  `,
  /* 4 */ `
  -- Money lent out through RovixEarn, mirrored from its events, and AI calls paid from what it earned.
  create table earn_positions (owner text primary key, deposited bigint not null default 0, ai boolean not null default true, updated_at timestamptz not null default now());
  alter table ai_calls add column source text not null default 'agent' check (source in ('agent','earnings')), add column charge_ref text, add column settled_tx text;
  create index on ai_calls (account) where source = 'earnings' and settled_tx is null;
  create index on ai_calls (charge_ref) where charge_ref is not null;
  `,
  /* 5 */ `
  -- Practice trading. Pretend money only: nothing here is part of the ledger.
  create table trade_desks (
    id text primary key, agent_id text not null references agents(id), account text not null, plan text not null check (plan in ('agent','steady','dips','trend')), market text, start_cash bigint not null, cash bigint not null check (cash >= 0),
    per_trade bigint not null, daily bigint not null, slippage_bps int not null, monthly_loss_bps int not null, frozen boolean not null default false, public boolean not null default false,
    traded_today bigint not null default 0, day text not null, month text not null, month_start bigint not null, last_run date, created_at timestamptz not null default now(), closed_at timestamptz
  );
  create unique index on trade_desks (agent_id) where closed_at is null;
  create table trade_holdings (desk_id text not null references trade_desks(id), market text not null, units bigint not null check (units > 0), cost bigint not null, primary key (desk_id, market));
  create table trade_fills (id text primary key, desk_id text not null references trade_desks(id), market text not null, side text not null, units bigint not null, usd bigint not null, price bigint not null, gain bigint, by text not null, created_at timestamptz not null default now());
  create index on trade_fills (desk_id, created_at desc);
  create table trade_values (desk_id text not null references trade_desks(id), day date not null, value bigint not null, primary key (desk_id, day));
  -- Daily closes, read once from the price feeds on Base.
  create table market_days (market text not null, day date not null, price bigint not null, primary key (market, day));
  create table market_blocks (day date primary key, block bigint not null);
  `,
  /* 6 */ `
  -- Desks can hold real money. Then the desk is a contract on Base, and what it holds is read from there.
  alter table trade_desks add column real boolean not null default false, add column address text unique, add column stocks boolean not null default true;
  alter table trade_fills add column status text not null default 'done' check (status in ('waiting','sent','done','failed')), add column payload jsonb, add column tx_hash text, add column failure text, add column failure_code text;
  create index on trade_fills (created_at) where status in ('waiting','sent');
  `,
  /* 7 */ `
  -- One bad item in a batch must not hold up the rest: it is tried alone, and then left to rest.
  alter table payments add column solo boolean not null default false;
  alter table vouchers add column solo boolean not null default false, add column rest_until timestamptz;
  alter table agents add column ai_rest_until timestamptz;
  alter table earn_positions add column rest_until timestamptz;
  -- A seller is paid at an address that is provably theirs: the wallet they sign in with, or their own account.
  update providers p set payout = d.wallet from developers d where d.id = p.developer_id and p.payout <> d.wallet and not exists (select 1 from accounts a where a.address = p.payout and a.developer_id = d.id);
  `,
  /* 8 */ `
  -- An agent's own daily limit for AI, kept by its contract too.
  alter table agents add column models_daily bigint not null default 0;
  -- Whether a payment's signature has ever been sent to Base, where anyone could use it until its deadline.
  alter table payments add column sent boolean not null default false;
  -- Where the owner was when they last opened the site: stocks are not offered everywhere.
  alter table developers add column stocks boolean not null default true;
  -- Things that need a person, and the ones someone has been told about.
  create table problems (code text primary key, detail text not null default '', since timestamptz not null default now(), seen_at timestamptz not null default now(), times int not null default 1);
  create table told (code text primary key, at timestamptz not null default now());
  `,
  /* 9 */ `
  -- Paying from a vault of stocks: in the stock itself, or in USDC by selling some.
  alter table payments drop constraint payments_rail_check;
  alter table payments add constraint payments_rail_check check (rail in ('account','credits','stock','shares','models'));
  alter table payments add column in_stock boolean not null default false;
  -- The stocks a seller takes as payment, by ticker. A star means any that Rovix lists. Null means none.
  alter table services add column stocks text[];
  -- AI use can be paid from a stock too. Then nothing is held in the ledger, and the vault is charged.
  alter table ai_calls drop constraint ai_calls_source_check;
  alter table ai_calls add constraint ai_calls_source_check check (source in ('agent','earnings','stock'));
  create index on ai_calls (agent_id) where source = 'stock' and charge_id is null and status in ('open','done');
  alter table agents add column stock_rest_until timestamptz;
  -- Things read from elsewhere that are fine to keep for a while.
  create table kept (key text primary key, value jsonb not null, at timestamptz not null default now());
  `,
  /* 10 */ `
  -- What agents buy from their own wallets, as Base shows it.
  create table purchases (
    id text primary key, account text not null, agent_id text not null references agents(id), signer text not null, payee text not null, amount bigint not null, url text,
    tx_hash text not null, log_index int not null, block bigint not null, created_at timestamptz not null, unique (tx_hash, log_index)
  );
  create index on purchases (account, created_at desc);
  create index on purchases (agent_id, created_at desc);
  -- What an agent says a purchase was for, until it is found.
  create table purchase_notes (id bigserial primary key, agent_id text not null references agents(id), payee text not null, amount bigint not null, url text not null, tx_hash text, purchase_id text references purchases(id), created_at timestamptz not null default now());
  create index on purchase_notes (id) where purchase_id is null;
  create index on payments (signer) where payee = signer;
  `,
  /* 11 */ `
  -- Keys of agents that run in an app connected by link. Encrypted, with a secret that is not in here.
  create table hosted_keys (address text primary key, developer_id text not null references developers(id), sealed text not null, sealed_by text not null, created_at timestamptz not null default now());
  create index on hosted_keys (developer_id);
  -- The agent a connected app pays as. Null means it can only look.
  alter table oauth_grants add column agent_id text references agents(id);
  `,
  /* 12 */ `
  -- Where an owner drew a line under a stock. The line itself is read from Base. This says where to look.
  create table stock_lines (account text not null, stock text not null, created_at timestamptz not null default now(), primary key (account, stock));
  `,
];
