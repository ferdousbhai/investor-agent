import { z } from "zod";
import { describeSchemaError, parseIsoDate } from "./validation.js";
import { openYahooSession, yahooFetch, type YahooSession } from "./yahoo-session.js";

const API_ORIGIN = "https://query2.finance.yahoo.com";

export const QUOTE_SUMMARY_MODULES = [
  "assetProfile",
  "balanceSheetHistory",
  "balanceSheetHistoryQuarterly",
  "calendarEvents",
  "cashflowStatementHistory",
  "cashflowStatementHistoryQuarterly",
  "defaultKeyStatistics",
  "earnings",
  "earningsHistory",
  "earningsTrend",
  "financialData",
  "fundOwnership",
  "incomeStatementHistory",
  "incomeStatementHistoryQuarterly",
  "indexTrend",
  "industryTrend",
  "insiderHolders",
  "insiderTransactions",
  "institutionOwnership",
  "majorHoldersBreakdown",
  "netSharePurchaseActivity",
  "price",
  "recommendationTrend",
  "secFilings",
  "summaryDetail",
  "summaryProfile",
  "upgradeDowngradeHistory",
] as const;

export type QuoteSummaryModule = typeof QUOTE_SUMMARY_MODULES[number];

type ScreenerId = "day_gainers" | "day_losers" | "most_actives";

export type HistoricalQuery = {
  period1: string;
  period2: string;
  interval: "1d" | "1wk" | "1mo";
};

export type OptionsQuery = { date?: string };

/** Fields Yahoo sends as epoch seconds or date text, decoded to `Date`. */
const DATE_FIELDS = new Set([
  "compensationAsOfEpochDate", "currentPeriodEndDate", "dateShortInterest", "dividendDate",
  "earningsCallDate", "earningsCallTimestampEnd", "earningsCallTimestampStart", "earningsDate",
  "earningsTimestamp", "earningsTimestampEnd", "earningsTimestampStart", "endDate", "epochDate",
  "epochGradeDate", "exDividendDate", "expiration", "expirationDate", "expirationDates",
  "expireDate", "expireIsoDate", "extendedMarketTime", "fundInceptionDate", "governanceEpochDate",
  "ipoExpectedDate", "lastDividendDate", "lastFiscalYearEnd", "lastTradeDate", "latestTransDate",
  "mostRecentQuarter", "nameChangeDate", "newListingDate", "nextFiscalYearEnd", "periodEndDate",
  "positionDirectDate", "positionIndirectDate", "positionSummaryDate", "postMarketTime",
  "preMarketTime", "quarter", "regularMarketTime", "reportDate", "reportedDate",
  "sharesShortPreviousMonthDate", "startDate",
]);
const RANGE_FIELDS = new Set(["fiftyTwoWeekRange", "regularMarketDayRange"]);
/** Yahoo sends an infinite ratio as the text "Infinity". */
const RATIO_FIELDS = new Set(["forwardPE", "trailingPE"]);

const ISO_DATE_TEXT = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z)?$/u;
const RANGE_TEXT = /^(-?[\d.]+) - (-?[\d.]+)$/u;

type YahooDate = number | string | null;

function decodeDate(value: YahooDate): Date | YahooDate {
  if (Number.isFinite(value)) return new Date(Number(value) * 1000);
  return value !== null && ISO_DATE_TEXT.test(String(value)) ? new Date(value) : value;
}

/**
 * Parses a Yahoo payload into plain values: `{ raw, fmt }` pairs become the raw number, `{}`
 * (Yahoo's "no value") becomes null, and the known date, range, and ratio fields are
 * decoded. Anything unrecognized passes through as sent, so new Yahoo values never fail a read.
 */
export function parseYahooJson(text: string) {
  return JSON.parse(text, (key, sent) => {
    let value = sent;
    if (value === null) return null;
    if (Object(value) === value && !Array.isArray(value)) {
      if (Number.isFinite(value.raw)) value = value.raw;
      else if (Object.keys(value).length === 0) return null;
    }
    if (DATE_FIELDS.has(key)) return Array.isArray(value) ? value.map(decodeDate) : decodeDate(value);
    if (key === "firstTradeDateMilliseconds") return Number.isFinite(value) ? new Date(value) : value;
    if (RATIO_FIELDS.has(key)) return Number(value);
    if (RANGE_FIELDS.has(key)) {
      const range = RANGE_TEXT.exec(value);
      return range === null ? value : { low: Number(range[1]), high: Number(range[2]) };
    }
    return value;
  });
}

/** Every endpoint wraps its answer in one named envelope, such as `{ optionChain: { ... } }`. */
const envelopeSchema = z.record(z.string(), z.object({
  result: z.array(z.looseObject({})).nullish(),
  error: z.object({ description: z.string() }).nullish(),
}));

/** Opens the envelope, if there is one: rate limiters and gateways answer in text or HTML. */
function parseEnvelope(text: string) {
  try {
    return Object.values(envelopeSchema.parse(parseYahooJson(text)))[0];
  } catch {
    return undefined;
  }
}

const seriesSchema = z.array(z.number().nullable()).optional();
const chartSchema = z.object({
  timestamp: z.array(z.number()).default([]),
  indicators: z.object({
    // Without prices in range, both lists arrive as `[{}]`, which parses to `[null]`.
    quote: z.array(z.object({
      open: seriesSchema,
      high: seriesSchema,
      low: seriesSchema,
      close: seriesSchema,
      volume: seriesSchema,
    }).nullable()),
    adjclose: z.array(z.object({ adjclose: seriesSchema }).nullable()).optional(),
  }),
});

function epochSeconds(date: string): string {
  return String(parseIsoDate(date) / 1000);
}

/** Runs a task now or once a slot frees up. */
type Limiter = <T>(task: () => Promise<T>) => Promise<T>;

/**
 * Caps how many tasks run at once. Queued tasks are released by whichever task finishes, so
 * this must stay within one process: on Workers, one request cannot resume another's I/O.
 */
export function limitConcurrency(max: number): Limiter {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (task) => {
    if (running < max) running++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}

/** The slice of Yahoo Finance's JSON API this server uses. */
export function createYahooClient(limit: Limiter = (task) => task()) {
  // Only a finished session is shared; see the note on pending promises in cache.ts.
  let session: YahooSession | undefined;

  async function request(path: string, params: Record<string, string>, sessionNeeded: boolean) {
    const url = new URL(path, API_ORIGIN);
    url.search = new URLSearchParams(params).toString();
    if (!sessionNeeded) return yahooFetch(url, {});

    const send = (current: YahooSession) => {
      url.searchParams.set("crumb", current.crumb);
      return yahooFetch(url, { cookies: current.cookies });
    };
    if (session !== undefined) {
      const response = await send(session);
      if (response.status !== 401) return response;
      // The crumb has expired, so fall through to a new session.
      await response.body?.cancel();
    }
    session = await openYahooSession();
    return send(session);
  }

  async function getResult(path: string, params: Record<string, string>, sessionNeeded = true) {
    const response = await limit(() => request(path, params, sessionNeeded));
    const envelope = parseEnvelope(await response.text());
    if (envelope?.error) throw new Error(envelope.error.description);
    if (!response.ok) throw new Error(`Yahoo answered HTTP ${response.status}: ${response.statusText}`);
    if (envelope === undefined) throw new Error("Yahoo returned a malformed response");
    const result = envelope.result?.[0];
    if (result === undefined) throw new Error("Yahoo returned no data for this request");
    return result;
  }

  return {
    quoteSummary: (symbol: string, { modules }: { modules: QuoteSummaryModule[] }) =>
      getResult(`/v10/finance/quoteSummary/${encodeURIComponent(symbol)}`, {
        formatted: "false",
        modules: modules.join(","),
      }),

    options: (symbol: string, { date }: OptionsQuery = {}) =>
      getResult(`/v7/finance/options/${encodeURIComponent(symbol)}`, {
        formatted: "false",
        lang: "en-US",
        region: "US",
        ...(date === undefined ? undefined : { date: epochSeconds(date) }),
      }),

    screener: ({ scrIds, count, start = 0 }: { scrIds: ScreenerId; count: number; start?: number }) =>
      getResult("/v1/finance/screener/predefined/saved", {
        lang: "en-US",
        region: "US",
        scrIds,
        count: String(count),
        start: String(start),
      }),

    historical: async (symbol: string, { period1, period2, interval }: HistoricalQuery) => {
      const startMs = parseIsoDate(period1);
      const endMs = parseIsoDate(period2);
      if (startMs === endMs) throw new Error("period1 and period2 cannot be the same date");
      if (startMs > endMs) throw new Error("period1 must be earlier than period2");
      const result = await getResult(`/v8/finance/chart/${encodeURIComponent(symbol)}`, {
        period1: String(startMs / 1000),
        period2: String(endMs / 1000),
        interval,
        events: "",
        includePrePost: "true",
        lang: "en-US",
        useYfid: "true",
      }, false);
      const chart = chartSchema.safeParse(result);
      if (!chart.success) {
        throw new Error(`Yahoo chart response was malformed: ${describeSchemaError(chart.error)}`);
      }
      const { timestamp, indicators } = chart.data;
      const quote = indicators.quote[0];
      const adjclose = indicators.adjclose?.[0]?.adjclose;
      return timestamp.flatMap((seconds, i) => {
        const prices = {
          open: quote?.open?.[i],
          high: quote?.high?.[i],
          low: quote?.low?.[i],
          close: quote?.close?.[i],
          volume: quote?.volume?.[i],
          ...(adjclose === undefined ? undefined : { adjClose: adjclose[i] }),
        };
        // Yahoo pads non-trading days with all-null rows. Partly null rows are kept, so that
        // validation reports them instead of quietly dropping a trading day.
        if (Object.values(prices).every((price) => price === null)) return [];
        return [{ date: new Date(seconds * 1000), ...prices }];
      });
    },
  };
}

export type YahooClient = ReturnType<typeof createYahooClient>;
