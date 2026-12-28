import { CacheTTL, getOrFetch } from "../lib/cache.js";
import { bollingerBands, ema, macd, rsi, sma } from "../lib/indicators.js";
import { validateTicker } from "../lib/validation.js";
import { getHistorical, type HistoricalRow } from "../lib/yahoo.js";

export type IndicatorType = "SMA" | "EMA" | "RSI" | "MACD" | "BBANDS";

export interface IndicatorOpts {
  period1?: string;
  period2?: string;
  timeperiod?: number;
  fastperiod?: number;
  slowperiod?: number;
  signalperiod?: number;
  nbdev?: number;
  numResults?: number;
}

export type IndicatorRow =
  | { date: string; sma: number | null }
  | { date: string; ema: number | null }
  | { date: string; rsi: number | null }
  | { date: string; macd: number | null; signal: number | null; histogram: number | null }
  | { date: string; upper: number | null; middle: number | null; lower: number | null };

const NO_MACD = { macd: null, signal: null, histogram: null };
const NO_BANDS = { upper: null, middle: null, lower: null };

function requirePositiveInteger(value: number, name: string): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

function formatDate(row: HistoricalRow): string {
  const date = row.date instanceof Date ? row.date.toISOString() : row.date;
  return date.slice(0, 10);
}

export async function calculateIndicator(
  ticker: string,
  indicator: IndicatorType,
  opts: IndicatorOpts
): Promise<IndicatorRow[]> {
  const normalizedTicker = validateTicker(ticker);
  const period1 = opts.period1 ?? new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
  const period2 = opts.period2 ?? new Date().toISOString().slice(0, 10);
  const timeperiod = requirePositiveInteger(opts.timeperiod ?? 14, "timeperiod");
  const fastperiod = requirePositiveInteger(opts.fastperiod ?? 12, "fastperiod");
  const slowperiod = requirePositiveInteger(opts.slowperiod ?? 26, "slowperiod");
  const signalperiod = requirePositiveInteger(opts.signalperiod ?? 9, "signalperiod");
  if (indicator === "RSI" && timeperiod < 2) {
    throw new Error("RSI requires timeperiod >= 2");
  }
  if (indicator === "MACD" && fastperiod >= slowperiod) {
    throw new Error("MACD fastperiod must be less than slowperiod");
  }
  const nbdev = opts.nbdev ?? 2;
  if (!Number.isFinite(nbdev) || nbdev <= 0) {
    throw new Error("nbdev must be a positive number");
  }
  const numResults = requirePositiveInteger(opts.numResults ?? 100, "numResults");

  let cacheKey = `ta:${normalizedTicker}:${indicator}:${period1}:${period2}`;
  if (indicator === "MACD") cacheKey += `:${fastperiod}:${slowperiod}:${signalperiod}`;
  else if (indicator === "BBANDS") cacheKey += `:${timeperiod}:${nbdev}`;
  else cacheKey += `:${timeperiod}`;

  const full = await getOrFetch<IndicatorRow[]>(
    cacheKey,
    async () => {
      const history = await getHistorical(normalizedTicker, { period1, period2, interval: "1d" });
      if (history.length === 0) throw new Error(`No historical data found for ${normalizedTicker}`);

      const dates = history.map(formatDate);
      const closes = history.map((row) => row.close);
      const minRequired = {
        SMA: timeperiod, EMA: timeperiod * 2, RSI: timeperiod + 1,
        MACD: slowperiod + signalperiod, BBANDS: timeperiod,
      } satisfies Record<IndicatorType, number>;

      if (history.length < minRequired[indicator]) {
        throw new Error(`Insufficient data for ${indicator}: ${history.length} points, need ${minRequired[indicator]}`);
      }

      switch (indicator) {
        case "SMA": {
          const values = sma(closes, timeperiod);
          return dates.map((date, i) => ({ date, sma: values[i] }));
        }
        case "EMA": {
          const values = ema(closes, timeperiod);
          return dates.map((date, i) => ({ date, ema: values[i] }));
        }
        case "RSI": {
          const values = rsi(closes, timeperiod);
          return dates.map((date, i) => ({ date, rsi: values[i] }));
        }
        case "MACD": {
          const points = macd(closes, fastperiod, slowperiod, signalperiod);
          return dates.map((date, i) => ({ date, ...(points[i] ?? NO_MACD) }));
        }
        case "BBANDS": {
          const points = bollingerBands(closes, timeperiod, nbdev);
          return dates.map((date, i) => ({ date, ...(points[i] ?? NO_BANDS) }));
        }
        default:
          throw new Error(`Unsupported indicator: ${String(indicator)}`);
      }
    },
    CacheTTL.TECHNICALS
  );

  return full.slice(-numResults);
}
