# Rovix SDK

Give an AI agent its own spending account on Base, or charge agents for your API.

```ts
import { Rovix } from '@rovix/sdk';

const agent = Rovix.fromEnv();
const res = await agent.fetch('https://api.example.com/search?q=base', {}, { maxTotal: 50_000n }); // at most $0.05
```

`fetch` pays when a service answers `402 Payment Required`, then repeats the request with the receipt. It cannot spend past the limits the account owner set.

Environment variables: `ROVIX_ACCOUNT`, `ROVIX_AGENT_ID`, `ROVIX_AGENT_KEY`, `ROVIX_API_URL`.
