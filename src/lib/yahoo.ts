import { z } from "zod";
import { CacheTTL, getOrFetch } from "./cache.js";
import { withRetry } from "./retry.js";
import { describeSchemaError, validateTicker } from "./validation.js";
import {
  createYahooClient,
  type HistoricalQuery,
  type OptionsQuery,
  type QuoteSummaryModule,
  type YahooClient,
} from "./yahoo-client.js";

const historicalRowSchema = z.object({
  date: z.union([
    z.date().refine((date) => Number.isFinite(date.getTime())),
    z.string().min(1).refine((date) => Number.isFinite(Date.parse(date))),
  ]),
  open: z.number(),
  high: z.number(),
  low: z.number(),
  close: z.number(),
  volume: z.number().nonnegative(),
  adjClose: z.number().optional(),
}).loose();

const historicalResponseSchema = z.array(historicalRowSchema);

export type HistoricalRow = z.infer<typeof historicalRowSchema>;

let client: YahooClient = createYahooClient();

export function yahooClient(): YahooClient {
  return client;
}

export function setYahooClient(next: YahooClient): void {
  client = next;
}

export function resetYahooClient(): void {
  client = createYahooClient();
}

export async function quoteSummary(
  symbol: string,
  modules: QuoteSummaryModule[]
) {
  if (modules.length === 0) throw new Error("At least one module is required");
  const ticker = validateTicker(symbol);
  const uniqueModules = [...new Set(modules)];
  const cacheKey = `qs:${ticker}:${[...uniqueModules].sort().join(",")}`;
  return getOrFetch(
    cacheKey,
    () => withRetry(() => yahooClient().quoteSummary(ticker, { modules: uniqueModules })),
    CacheTTL.QUOTE_SUMMARY
  );
}

export async function getHistorical(
  symbol: string,
  opts: HistoricalQuery
): Promise<HistoricalRow[]> {
  const ticker = validateTicker(symbol);
  const cacheKey = `hist:${ticker}:${opts.period1}:${opts.period2}:${opts.interval}`;
  return getOrFetch<HistoricalRow[]>(
    cacheKey,
    async () => {
      const raw = await withRetry(() => yahooClient().historical(ticker, opts));
      const parsed = historicalResponseSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error(`Yahoo historical response was malformed: ${describeSchemaError(parsed.error)}`);
      }
      return parsed.data;
    },
    CacheTTL.TECHNICALS
  );
}

/**
 * Yahoo's options payload is forwarded to callers verbatim. Only `options` is inspected
 * downstream, and it is left unparsed here because callers validate the chain themselves.
 */
export interface YahooOptionsPayload {
  options?: unknown;
}

export async function getOptions(
  symbol: string,
  opts?: OptionsQuery
): Promise<YahooOptionsPayload> {
  const ticker = validateTicker(symbol);
  const cacheKey = `opts:${ticker}:${opts?.date ?? ""}`;
  return getOrFetch(
    cacheKey,
    () => withRetry(
      () => yahooClient().options(ticker, opts),
      { maxAttempts: 2, initialDelayMs: 500, attemptTimeoutMs: 12_000 },
    ),
    CacheTTL.QUOTE_SUMMARY
  );
}
