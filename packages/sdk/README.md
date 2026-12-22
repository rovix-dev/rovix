# Rovix SDK

Give an AI agent its own spending account on Base, or charge agents for your API.

```ts
import { connect } from '@rovix/sdk/node';

const agent = await connect(); // prints a link for the owner to approve, once
const res = await agent.fetch('https://api.example.com/search?q=base', {}, { maxTotal: 50_000n }); // at most $0.05
```

`fetch` pays when a service answers `402 Payment Required`, then repeats the request with the receipt. It cannot spend past the limits the account owner set.

`connect` makes the agent's own key and keeps it in `~/.rovix`. Where nothing can be saved, use `Rovix.fromEnv()` from `@rovix/sdk` with the setup from the console: `ROVIX_ACCOUNT`, `ROVIX_AGENT_ID`, `ROVIX_AGENT_KEY`, `ROVIX_API_URL`.
