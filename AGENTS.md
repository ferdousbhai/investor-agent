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
pnpm run lint:prose
pnpm run build
```

## Audit, UI & Ship Rules

- **Financial math & scales**: validate calendar dates, date order, ticker path boundaries, and indicator periods (`RSI >= 2`, `MACD fast < slow`, neutral `50` on flat RSI); if UI charts or tables are ever added, keep incomparable units/tiers separated, use center-zero diverging bars for signed values, and never floor bar scales at an arbitrary constant.
- **Subtractive UI & clean copy**: keep tool schemas, descriptions, docs, and any future UI free of redundant sections, repeated CTAs/links, restating subtitles, and defensive hedges (`pnpm run lint:prose` must pass with 0 warnings).
- **Security & HTTP**: never trust raw `X-Forwarded-Host`/`Proto`; URL-encode all external path/query segments; set timeouts and cancel unused upstream bodies; ship security headers (`X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `CSP frame-ancestors`) and `Cache-Control: no-store` on API/MCP responses.
- **Verify locally**: pass `pnpm run typecheck`, `pnpm run test`, `pnpm run lint`, `pnpm run lint:prose`, `pnpm run build`, `cf deploy --dry-run`, stdio MCP smoke tests, and local `cf dev` checks (plus headless `1440x900` & `390x844` `agent-browser --session investor-agent` with `trap` cleanup if any web UI exists).
- **Ship means verified**: `investor-agent` is a self-host Worker template with no active production Worker (retired); push `main`, watch any triggered CI green, and verify locally via `cf deploy --dry-run`, `cf dev`, and stdio CLI (run `pnpm run deploy`, never `pnpm deploy` built-in, only if self-hosting a live Worker, then check HTTP status, security headers, and MCP handshake).

## Cloudflare CLI

Use the `cf` CLI for Cloudflare work in this repository: deploys, builds and their
logs, secrets, D1, R2, Tunnels and network routes. Use Wrangler or the dashboard
only where `cf` has no command for the task. Find commands with
`cf cli search "<what you want to do>"`, then check `<command> --help`.
