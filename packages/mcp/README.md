# Rovix MCP server

Lets an agent check its budget, pay requests and call paid services, inside the limits its owner set.

Add it to any MCP client and ask your agent to connect. It gives you a link and a code. Open the link, check the code, approve. The agent makes its own key and keeps it in `~/.rovix` on that machine, so there is nothing to copy.

Set `ROVIX_AGENT_NAME` to run several agents on one machine. To use an agent added in the console, set `ROVIX_ACCOUNT`, `ROVIX_AGENT_ID`, `ROVIX_AGENT_KEY` and `ROVIX_API_URL` instead. There is no tool for changing limits, because an agent cannot change them.
