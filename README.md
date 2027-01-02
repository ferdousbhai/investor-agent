# investor-agent

Financial research MCP server for long-term investors.

## Trading options?

**[spicy.trade](https://spicy.trade)** is the options and brokerage MCP built on top of this: catalysts, SEC filings, daily options briefs, and (on Pro with your own tastytrade login) live quotes, IV rank, Greeks, and guarded orders in Claude, ChatGPT, and Gemini.

- **1-click tastytrade on Claude / Gemini / ChatGPT (Pro):** connect `https://spicy.trade/mcp/tastytrade` (no API keys or refresh tokens to paste).
- **Public research, no account needed:**

```bash
claude mcp add --transport http spicytrade https://spicy.trade/mcp
codex mcp add spicytrade --url https://spicy.trade/mcp
agy mcp add spicytrade https://spicy.trade/mcp
```

Free covers public research with no account and 1 local read-only brokerage account via CLI. [SpicyTrade Pro](https://spicy.trade/pricing) (`$10/mo` or `$99/yr`, 30-day free trial) unlocks hosted `/mcp/tastytrade`, guarded defined-risk orders, multi-account and multi-broker access, and email/agent alerts on positions you hold (new SEC filings, catalysts, dates, expiry, and EOD moves beside your reason for holding). Local CLI setup: [spicy.trade/connect](https://spicy.trade/connect). Nothing it returns is investment advice.

## Setup

This package is not published to npm. Do not run `npx investor-agent`: nothing under that npm name is published by this project. Build from this repository instead:

```bash
git clone https://github.com/ferdousbhai/investor-agent.git
cd investor-agent
pnpm install
pnpm run build
```

Then point your client at the built entry point:

```json
{
  "mcpServers": {
    "investor-agent": {
      "command": "node",
      "args": ["/absolute/path/to/investor-agent/dist/index.js"]
    }
  }
}
```

## Tools

| Tool | Description |
|------|-------------|
| `get_stock_info` | Stock fundamentals — price, financials, earnings, ownership, analyst ratings, profile |
| `historical_prices` | OHLCV price history (default: 1 year weekly, limit 100) |
| `get_options` | Options contracts sorted by open interest (default: top 25 per type) |
| `market_movers` | Top gaining, losing, or most active stocks |
| `earnings_calendar` | Upcoming earnings reports from NASDAQ |
| `fear_greed_index` | Fear & Greed index (CNN for stocks, Alternative.me for crypto) |
| `technical_indicator` | SMA, EMA, RSI, MACD, or Bollinger Bands |

## Development

```bash
pnpm install
pnpm run test
pnpm run typecheck
```

## Deploy to Cloudflare Workers

The server also runs as a remote MCP server on Workers (`src/worker.ts`). `cloudflare.config.ts` is ready to deploy as-is with the `cf` CLI:

```bash
pnpm install
pnpm run deploy
```

Point your client at `https://investor-agent.<your-subdomain>.workers.dev/mcp`, or attach a custom domain in the Cloudflare dashboard.

## License

MIT
