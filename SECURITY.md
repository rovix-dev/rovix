# Security

Report anything exploitable through [private reporting](https://github.com/rovix-dev/rovix/security/advisories/new), not a public issue.

## Roles

| Role | Held by | Can | Cannot |
|---|---|---|---|
| Account owner | The customer's wallet | Everything on their own account | Affect other accounts |
| Agent signer | The customer's agent. For agents used by link in Claude or ChatGPT, the Rovix server, encrypted (`src/server/hosted.ts`) | Sign payments within its limits | Change limits, withdraw |
| Connected app | Claude, ChatGPT and others, with a one hour token | Look, pause an agent, pay as the one agent its owner chose | Withdraw, change limits, resume, pay as another agent |
| Operator | The Rovix server | Submit signed payments and credit totals, set a fee up to 1.5%, charge for AI use to `RovixRevenue` where the owner allows it, up to the daily limit they set for each agent | Pay anyone else, change a limit, withdraw. With the keys of agents used by link it can pay anyone as those agents, within their limits |
| Protocol admin | The deployer's wallet | Announce an operator, which can start two days later, and remove one at once. Set the fee up to 1.5%, pause payments, record deductions, set each revenue destination once. Take a stock off the list at once, and add one two days after announcing it | Withdraw or freeze customer money, block withdrawals or redemptions, start an operator, list a stock or give one a new price feed without the two days |

No contract is upgradeable. Accounts are minimal proxies to a fixed implementation.

## If something goes wrong

The admin does all of this at `/app/admin`, signed in with the admin wallet.

1. **Contract problem:** press Pause, which calls `setPaused(true)`. Payments and credit claims stop. Withdrawals and redemptions continue.
2. **Operator key leaked:** remove it (`removeOperator`). It stops at once. Start the spare (`startOperator`) and put its key in `ROVIX_OPERATOR_KEY`. A new one has to be announced two days ahead, so always keep a spare that is announced and started.
3. **Network fees run low:** trades and statements stop at 0.0003 ETH so payments can go on. Top up the operator.
4. **Ledger mismatch:** the affected account is put on hold automatically. Compare `GET /account/reconciliation` with the chain. Correct the ledger with a new entry. Entries cannot be edited.
5. **Database lost:** restore the latest backup. Chain events after it are read again automatically. Credit payments that were accepted but not collected exist only in the database, so keep point-in-time recovery on.
