import { z } from "zod";
import { CacheTTL, getOrFetch } from "../lib/cache.js";
import { fetchJson } from "../lib/fetch.js";
import { ISO_DATE, parseIsoDate } from "../lib/validation.js";

const NASDAQ_HEADERS = { Referer: "https://www.nasdaq.com/" };

const symbolSchema = z.string().refine((symbol) => symbol.trim() !== "");

/** NASDAQ omits fields it has no value for, so everything but the symbol may be absent. */
export interface EarningsCalendarRow {
  date: string;
  symbol: string;
  name: string | undefined;
  time: string | undefined;
  quarter: string | undefined;
  epsForecast: string | undefined;
  lastYearEPS: string | undefined;
}

export interface EarningsCalendarOptions {
  date?: string;
  symbol?: string;
  offset?: number;
  count?: number;
}

export interface EarningsCalendarResult {
  date: string;
  total: number;
  offset: number;
  truncated: boolean;
  rows: EarningsCalendarRow[];
}

export async function fetchNasdaqEarningsCalendar(
  opts: EarningsCalendarOptions = {}
): Promise<EarningsCalendarResult> {
  if (opts.date !== undefined) {
    if (!ISO_DATE.test(opts.date)) {
      throw new Error("Date must be in YYYY-MM-DD format");
    }
    parseIsoDate(opts.date);
  }
  const offset = opts.offset ?? 0;
  if (!Number.isInteger(offset) || offset < 0) {
    throw new Error("Offset must be a non-negative integer");
  }
  if (opts.count !== undefined && (!Number.isInteger(opts.count) || opts.count < 1)) {
    throw new Error("Count must be a positive integer");
  }
  const normalizedSymbol = opts.symbol?.trim().toUpperCase();
  if (opts.symbol !== undefined && normalizedSymbol === "") {
    throw new Error("Symbol filter cannot be empty");
  }

  // NASDAQ keys this calendar by US exchange day, so "today" must be resolved in
  // exchange time, because a UTC date rolls over five hours early and gets cached.
  const dateStr =
    opts.date ?? new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());

  const allRows = await getOrFetch<EarningsCalendarRow[]>(
    `earnings_cal:${dateStr}`,
    async () => {
      const raw = await fetchJson<{
        data?: { rows?: Array<Record<string, string>> | null } | null;
      } | null>(`https://api.nasdaq.com/api/calendar/earnings?date=${encodeURIComponent(dateStr)}`, NASDAQ_HEADERS);

      // A null `data` or `rows` is NASDAQ's "no reports scheduled" answer (weekends and
      // holidays); a present `data` without `rows` is malformed and must still fail.
      const data = raw?.data;
      const rawRows = data?.rows;
      if (data === null || rawRows === null) return [];
      if (!Array.isArray(rawRows)) {
        throw new Error("NASDAQ earnings response did not include a rows array");
      }

      return rawRows.map((row, index) => {
        const symbol = symbolSchema.safeParse(row.symbol);
        if (!symbol.success) {
          throw new Error(`NASDAQ earnings row ${index} is missing a symbol`);
        }
        return {
          date: dateStr,
          symbol: symbol.data,
          name: row.name,
          time: row.time,
          quarter: row.fiscalQuarterEnding,
          epsForecast: row.epsForecast,
          lastYearEPS: row.lastYearEPS,
        };
      });
    },
    CacheTTL.EARNINGS_CALENDAR
  );

  const matchingRows = normalizedSymbol === undefined
    ? allRows
    : allRows.filter((row) => row.symbol.trim().toUpperCase() === normalizedSymbol);

  const rows = opts.count === undefined
    ? matchingRows.slice(offset)
    : matchingRows.slice(offset, offset + opts.count);

  return {
    date: dateStr,
    total: matchingRows.length,
    offset,
    truncated: offset + rows.length < matchingRows.length,
    rows,
  };
}
