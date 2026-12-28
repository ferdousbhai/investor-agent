import { CacheTTL, getOrFetch } from "../lib/cache.js";
import { withRetry } from "../lib/retry.js";
import { yahooClient } from "../lib/yahoo.js";
import { describeSchemaError } from "../lib/validation.js";
import { z } from "zod";

const SCREENER_MAP = {
  "gainers": "day_gainers",
  "losers": "day_losers",
  "most-active": "most_actives",
} as const;

type MoverCategory = keyof typeof SCREENER_MAP;

function isMoverCategory(value: string): value is MoverCategory {
  return Object.hasOwn(SCREENER_MAP, value);
}

export interface MarketMover {
  Symbol: string;
  Name: string | undefined;
  Price: number;
  Change: number;
  "Change %": number;
  Volume: number | undefined;
  "Market Cap": number | undefined;
}

/**
 * Yahoo Finance's predefined screener endpoint rejects single-request `count` values
 * above 250 ("size is too large"); larger caller requests paginate via `start`.
 */
export const YAHOO_SCREENER_MAX_PAGE_SIZE = 250;

const screenerTotalSchema = z.number().int().nonnegative().optional();

const quoteSchema = z.object({
  symbol: z.string().min(1),
  shortName: z.string().min(1).optional(),
  longName: z.string().min(1).optional(),
  regularMarketPrice: z.number(),
  regularMarketChange: z.number(),
  regularMarketChangePercent: z.number(),
  // Yahoo's own screener contract leaves these two optional; ETFs and funds routinely omit
  // marketCap, so requiring them would reject the whole page over one such row.
  regularMarketVolume: z.number().nonnegative().nullish(),
  marketCap: z.number().nonnegative().nullish(),
}).refine((quote) => quote.shortName !== undefined || quote.longName !== undefined, {
  message: "quote must include a shortName or longName",
});

interface ScreenerPage {
  rows: MarketMover[];
  total: number | undefined;
}

async function fetchScreenerPage(
  category: MoverCategory,
  start: number
): Promise<ScreenerPage> {
  return getOrFetch<ScreenerPage>(
    `movers:${category}:${start}`,
    async () => {
      const result = await withRetry(() =>
        yahooClient().screener({
          scrIds: SCREENER_MAP[category],
          count: YAHOO_SCREENER_MAX_PAGE_SIZE,
          start,
        })
      );
      const quotes = result.quotes;
      if (!Array.isArray(quotes)) {
        throw new Error("Yahoo screener response did not include a quotes array");
      }
      const total = screenerTotalSchema.safeParse(result.total);
      if (!total.success) {
        throw new Error(`Yahoo screener total was malformed: ${describeSchemaError(total.error)}`);
      }

      const rows = quotes.map((quote, index) => {
        const parsed = quoteSchema.safeParse(quote);
        if (!parsed.success) {
          throw new Error(
            `Yahoo screener quote ${start + index} was malformed: ${describeSchemaError(parsed.error)}`
          );
        }
        const q = parsed.data;
        return {
          Symbol: q.symbol,
          Name: q.shortName ?? q.longName,
          Price: q.regularMarketPrice,
          Change: q.regularMarketChange,
          "Change %": q.regularMarketChangePercent,
          Volume: q.regularMarketVolume ?? undefined,
          "Market Cap": q.marketCap ?? undefined,
        };
      });

      return { rows, total: total.data };
    },
    CacheTTL.MARKET_MOVERS
  );
}

export async function fetchMarketMovers(
  category: string,
  count: number
): Promise<MarketMover[]> {
  if (!isMoverCategory(category)) {
    throw new Error(`Invalid category '${category}'. Valid: gainers, losers, most-active`);
  }
  if (!Number.isInteger(count) || count < 1) {
    throw new Error("Count must be a positive integer");
  }

  const collected: MarketMover[] = [];
  const seen = new Set<string>();
  let start = 0;

  while (collected.length < count) {
    const page = await fetchScreenerPage(category, start);
    if (page.rows.length === 0) break;

    let added = 0;
    for (const row of page.rows) {
      if (seen.has(row.Symbol)) continue;
      seen.add(row.Symbol);
      collected.push(row);
      added++;
      if (collected.length === count) break;
    }

    start += page.rows.length;

    if (added === 0) break;
    if (page.total !== undefined) {
      if (start >= page.total) break;
    } else if (page.rows.length < YAHOO_SCREENER_MAX_PAGE_SIZE) {
      break;
    }
  }

  return collected;
}
