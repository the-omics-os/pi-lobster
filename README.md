# pi-lobster

Short, readable rows for [Lobster AI](https://lobsterbio.com)'s MCP tools in the [pi](https://pi.dev) coding agent.

Lobster AI is an open-source bioinformatics engine. Its MCP server (`lobster mcp --stdio`) lets a coding agent start
analysis runs, wait for them and answer the questions a run asks. Without this package, pi shows each call as raw
JSON. With it, each call reads like this:

```
🦞 run · "Run QC on my data"
⏳ running

🦞 wait · run_71c53ee4 · 12s
? needs decision · Plan: data_expert_agent runs one check on the loaded input. Go ahead?

🦞 answer · Go ahead (human)
↳ answered (human)

🦞 wait · run_71c53ee4
✓ completed · 42s · 2 files · 1 warning
```

- The call row names the tool and what it is about: the question, the run or the answer. While the call runs, the row
  shows how long it has been waiting.
- The result row shows the reply's `headline` in a status colour. **Ctrl+O** expands it to the full JSON reply.
- The model still receives Lobster's reply unchanged. This package changes only what the transcript shows.

## Install

1. Install Lobster AI and set up a project: see the [installation guide](https://docs.omics-os.com/docs/getting-started/installation).
2. Add the MCP server to `~/.pi/agent/mcp.json`, or to `.pi/mcp.json` in a project:

   ```json
   {
     "mcpServers": {
       "lobster": {
         "command": "lobster",
         "args": ["mcp", "--stdio"],
         "directTools": true,
         "toolPrefix": "none",
         "requestTimeoutMs": 3600000,
         "timeout": 3600,
         "exposure": "direct"
       }
     }
   }
   ```

   The same entry works with pi's built-in MCP and with [pi-mcp-adapter](https://www.npmjs.com/package/pi-mcp-adapter),
   and each ignores the other's keys. Both give the model Lobster's tools directly: pi names them
   `mcp__lobster__lobster_run` and so on, the adapter `lobster_run` (not `lobster_lobster_run`). Both let one tool call
   last up to an hour, so `lobster_wait` can wait for a whole run.

3. Install this package:

   ```bash
   pi install npm:@omicsos/pi-lobster
   ```

More about Lobster's MCP server: [Lobster MCP guide](https://docs.omics-os.com/docs/guides/lobster-mcp).

## Versions

- **Lobster AI 1.3.2 and later** put the one-line `headline` first in every reply. With 1.3.1 and earlier, the call
  rows are short, but the result rows stay as pi draws them.
- **pi** needs `pi.registerToolRenderer`, which pi 1.5.1 has. A pi without it loads the package and changes nothing.

## Development

```bash
npm install
npm test
npm run typecheck
```

The tests render recorded Lobster replies at widths 80 and 40.

## License

MIT
