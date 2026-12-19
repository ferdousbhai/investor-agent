# investor-agent

MCP server for market data, available through a stdio CLI and Cloudflare Worker transport.

## Code index

- `src/server.ts` — `McpServer` construction and tool registration
- `src/index.ts` — stdio entry point
- `src/worker.ts` — Worker transport entry point
- `src/tools/` — MCP tool implementations
- `src/lib/yahoo.ts` — Yahoo client seam, and cached, retried market-data access
- `src/lib/yahoo-client.ts` — the Yahoo endpoints in use, and decoding of their payloads
- `src/lib/yahoo-session.ts` — Yahoo's cookies, crumb, and European consent flow
- `src/lib/indicators.ts` — SMA, EMA, RSI, MACD, and Bollinger Bands
- `src/lib/cache.ts`, `src/lib/retry.ts`, and `src/lib/fetch.ts` — request resilience
- `src/lib/validation.ts` — shared input validation
- `test/` — tool and library tests
- `cloudflare.config.ts` — Worker configuration; `vite.config.ts` — Worker build

Tool contracts and TypeScript types are authoritative and must change together.

Code outside `src/index.ts` runs on both Node and Workers, so use web-standard APIs only. On
Workers, module state may hold settled values (a Yahoo session, cached results) but never a
pending promise. Nothing may write to stdout: over stdio it carries the MCP protocol.

## Commands

```sh
pnpm run typecheck
pnpm run test
pnpm run lint
pnpm run build
```

## Cloudflare CLI

Use the `cf` CLI for Cloudflare work in this repository: deploys, builds and their
logs, secrets, D1, R2, Tunnels and network routes. Use Wrangler or the dashboard
only where `cf` has no command for the task. Find commands with
`cf cli search "<what you want to do>"`, then check `<command> --help`.
