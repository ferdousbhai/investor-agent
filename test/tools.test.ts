import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { clearCache } from "../src/lib/cache.js";
import { resetYahooClient, setYahooClient, getHistorical } from "../src/lib/yahoo.js";
import { fetchJson } from "../src/lib/fetch.js";

const yahoo = {
  historical: vi.fn(),
  options: vi.fn(),
  screener: vi.fn(),
};

const mockFetch = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", mockFetch);
  mockFetch.mockReset();
  clearCache();

  yahoo.historical.mockReset();
  yahoo.options.mockReset();
  yahoo.screener.mockReset();
  setYahooClient(yahoo);
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetYahooClient();
});

describe("fetchJson", () => {
  it("returns parsed JSON on success", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ price: 150 }),
    });

    const result = await fetchJson("https://example.com/api");
    expect(result).toEqual({ price: 150 });
    expect(mockFetch).toHaveBeenCalledOnce();
  });

  it("throws on non-OK response and cancels its body", async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    mockFetch.mockResolvedValue({
      ok: false,
      status: 404,
      statusText: "Not Found",
      body: { cancel },
    });

    await expect(fetchJson("https://example.com/missing")).rejects.toThrow(
      "HTTP 404"
    );
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("passes custom headers merged with browser headers and a timeout signal", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({}),
    });

    await fetchJson("https://example.com/api", { Authorization: "Bearer xyz" });
    const callInit = mockFetch.mock.calls[0][1];
    expect(callInit.headers).toHaveProperty("Authorization", "Bearer xyz");
    expect(callInit.headers).toHaveProperty("User-Agent");
    expect(callInit.signal).toBeInstanceOf(AbortSignal);
  });
});

describe("getHistorical", () => {
  it("returns historical price data", async () => {
    const mockData = [
      { date: new Date("2024-01-01"), open: 148, high: 150, low: 147, close: 149, volume: 1000000 },
      { date: new Date("2024-01-02"), open: 149, high: 151, low: 148, close: 150, volume: 1100000 },
    ];
    yahoo.historical.mockResolvedValue(mockData);

    const result = await getHistorical("AAPL", {
      period1: "2024-01-01",
      period2: "2024-06-01",
      interval: "1d",
    });
    expect(Array.isArray(result)).toBe(true);
    expect(result).toHaveLength(2);
    expect(result[0]).toHaveProperty("close", 149);
  });

  it("rejects malformed historical rows instead of caching partial OHLCV data", async () => {
    yahoo.historical.mockResolvedValue([
      { date: new Date("2024-01-01"), close: 149 },
    ]);

    await expect(
      getHistorical("AAPL", { period1: "2024-01-01", period2: "2024-06-01", interval: "1d" })
    ).rejects.toThrow("Yahoo historical response was malformed");
  });
});

import { fetchCnnFearGreed, fetchCryptoFearGreed } from "../src/tools/fear-greed.js";
import { fetchMarketMovers, YAHOO_SCREENER_MAX_PAGE_SIZE } from "../src/tools/market-movers.js";
import { fetchNasdaqEarningsCalendar } from "../src/tools/earnings.js";
import { calculateIndicator } from "../src/tools/technical-indicators.js";
import worker from "../src/worker.js";

describe("fetchCnnFearGreed", () => {
  it("returns fear and greed data from CNN API", async () => {
    const mockResponse = {
      fear_and_greed: { score: 55, rating: "Neutral" },
      market_volatility_vix: { score: 20, rating: "Low" },
    };

    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(mockResponse),
    });

    const result = await fetchCnnFearGreed();
    expect(result).toHaveProperty("fear_and_greed");
    expect(result).toHaveProperty("market_volatility_vix");
  });

  it("strips fear_and_greed_historical key", async () => {
    const mockResponse = {
      fear_and_greed: { score: 55, rating: "Neutral" },
      fear_and_greed_historical: { data: [1, 2, 3] },
    };

    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(mockResponse),
    });

    const result = await fetchCnnFearGreed();
    expect(result).not.toHaveProperty("fear_and_greed_historical");
  });

  it("strips data arrays from inner indicators", async () => {
    const mockResponse = {
      fear_and_greed: { score: 55, rating: "Neutral", data: [1, 2, 3] },
    };

    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(mockResponse),
    });

    const result = await fetchCnnFearGreed();
    expect(result.fear_and_greed).not.toHaveProperty("data");
  });

  it("rejects an incomplete CNN response", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ fear_and_greed: {} }),
    });

    await expect(fetchCnnFearGreed()).rejects.toThrow(
      "CNN fear and greed response was malformed"
    );
  });
});

describe("fetchCryptoFearGreed", () => {
  it("returns crypto fear and greed data", async () => {
    const mockResponse = {
      data: [
        { value: "72", value_classification: "Greed", timestamp: "1700000000" },
      ],
    };

    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(mockResponse),
    });

    const result = await fetchCryptoFearGreed();
    expect(result.value).toBe("72");
    expect(result.classification).toBe("Greed");
    expect(result.timestamp).toBe("1700000000");
  });

  it("rejects an incomplete crypto response", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ data: [{}] }),
    });

    await expect(fetchCryptoFearGreed()).rejects.toThrow(
      "Crypto fear and greed response was malformed"
    );
  });
});

function makeScreenerQuote(index: number) {
  return {
    symbol: `SYM${index}`,
    shortName: `Company ${index}`,
    regularMarketPrice: 100 + index,
    regularMarketChange: 5,
    regularMarketChangePercent: 5,
    regularMarketVolume: 1_000_000,
    marketCap: 10_000_000_000,
  };
}

describe("fetchMarketMovers", () => {
  it("returns mapped market movers from screener API and tolerates null optional metrics", async () => {
    yahoo.screener.mockResolvedValue({
      quotes: [
        { symbol: "NVDA", shortName: "NVIDIA", regularMarketPrice: 900, regularMarketChange: 50, regularMarketChangePercent: 5.8, regularMarketVolume: 80000000, marketCap: 2200000000000 },
        { symbol: "SPY", shortName: "SPDR S&P 500", regularMarketPrice: 500, regularMarketChange: 2, regularMarketChangePercent: 0.4, regularMarketVolume: null, marketCap: null },
      ],
    });

    const result = await fetchMarketMovers("gainers", 25);
    expect(Array.isArray(result)).toBe(true);
    expect(result).toHaveLength(2);
    expect(result[0]).toHaveProperty("Symbol", "NVDA");
    expect(result[1]).toMatchObject({ Symbol: "SPY", Volume: undefined, "Market Cap": undefined });
    expect(yahoo.screener).toHaveBeenCalledOnce();
    expect(yahoo.screener).toHaveBeenCalledWith({
      scrIds: "day_gainers",
      count: YAHOO_SCREENER_MAX_PAGE_SIZE,
      start: 0,
    });
  });

  it("allows counts above 100 and paginates across Yahoo's 250-item page size", async () => {
    const total = 360;
    const allQuotes = Array.from({ length: total }, (_, i) => makeScreenerQuote(i));
    yahoo.screener.mockImplementation(({ start = 0, count }: { start?: number; count: number }) =>
      Promise.resolve({
        total,
        quotes: allQuotes.slice(start, start + count),
      })
    );

    const first = await fetchMarketMovers("most-active", 150);
    expect(first).toHaveLength(150);
    expect(first[149]?.Symbol).toBe("SYM149");
    expect(yahoo.screener).toHaveBeenCalledTimes(1);

    const expanded = await fetchMarketMovers("most-active", 300);
    expect(expanded).toHaveLength(300);
    expect(expanded[0]?.Symbol).toBe("SYM0");
    expect(expanded[299]?.Symbol).toBe("SYM299");
    // Page 0 was reused from cache; only page 1 (start: 250) hit Yahoo.
    expect(yahoo.screener).toHaveBeenCalledTimes(2);
    expect(yahoo.screener).toHaveBeenLastCalledWith({
      scrIds: "most_actives",
      count: YAHOO_SCREENER_MAX_PAGE_SIZE,
      start: YAHOO_SCREENER_MAX_PAGE_SIZE,
    });

    // Asking for more than Yahoo's total stops at total without extra requests.
    const all = await fetchMarketMovers("most-active", 500);
    expect(all).toHaveLength(total);
    expect(yahoo.screener).toHaveBeenCalledTimes(2);
  });

  it("deduplicates symbols shifted across pages and terminates on duplicate pages", async () => {
    const page0 = Array.from({ length: YAHOO_SCREENER_MAX_PAGE_SIZE }, (_, i) => makeScreenerQuote(i));
    const page1 = [
      makeScreenerQuote(YAHOO_SCREENER_MAX_PAGE_SIZE - 1),
      makeScreenerQuote(YAHOO_SCREENER_MAX_PAGE_SIZE),
      makeScreenerQuote(YAHOO_SCREENER_MAX_PAGE_SIZE + 1),
    ];
    yahoo.screener
      .mockResolvedValueOnce({ total: YAHOO_SCREENER_MAX_PAGE_SIZE + 2, quotes: page0 })
      .mockResolvedValueOnce({ total: YAHOO_SCREENER_MAX_PAGE_SIZE + 2, quotes: page1 });

    const result = await fetchMarketMovers("gainers", YAHOO_SCREENER_MAX_PAGE_SIZE + 5);
    expect(result).toHaveLength(YAHOO_SCREENER_MAX_PAGE_SIZE + 2);
    expect(new Set(result.map((row) => row.Symbol)).size).toBe(result.length);
  });

  it("stops instead of looping if Yahoo repeats identical pages without a total", async () => {
    const page0 = Array.from({ length: YAHOO_SCREENER_MAX_PAGE_SIZE }, (_, i) => makeScreenerQuote(i));
    yahoo.screener.mockResolvedValue({ quotes: page0 });

    const result = await fetchMarketMovers("losers", YAHOO_SCREENER_MAX_PAGE_SIZE * 2);
    expect(result).toHaveLength(YAHOO_SCREENER_MAX_PAGE_SIZE);
    expect(yahoo.screener).toHaveBeenCalledTimes(2);
  });

  it("throws on invalid category", async () => {
    await expect(
      fetchMarketMovers("invalid", 10)
    ).rejects.toThrow("Invalid category");
  });

  it("throws when Yahoo omits the quotes array", async () => {
    yahoo.screener.mockResolvedValue({});

    await expect(fetchMarketMovers("gainers", 10)).rejects.toThrow(
      "did not include a quotes array"
    );
  });

  it("throws when Yahoo returns a malformed total", async () => {
    yahoo.screener.mockResolvedValue({ quotes: [], total: -1 });

    await expect(fetchMarketMovers("gainers", 10)).rejects.toThrow(
      "Yahoo screener total was malformed"
    );
  });

  it("rejects non-positive or non-integer counts instead of silently clamping them", async () => {
    await expect(fetchMarketMovers("gainers", 0)).rejects.toThrow(
      "Count must be a positive integer"
    );
    await expect(fetchMarketMovers("gainers", -5)).rejects.toThrow(
      "Count must be a positive integer"
    );
    await expect(fetchMarketMovers("gainers", 2.5)).rejects.toThrow(
      "Count must be a positive integer"
    );
  });

  it("rejects malformed quotes instead of returning undefined fields", async () => {
    yahoo.screener.mockResolvedValue({ quotes: [{}] });

    await expect(fetchMarketMovers("gainers", 10)).rejects.toThrow(
      "Yahoo screener quote 0 was malformed"
    );
  });

  it("reports the global quote index when a later page contains a malformed quote", async () => {
    const page0 = Array.from({ length: YAHOO_SCREENER_MAX_PAGE_SIZE }, (_, i) => makeScreenerQuote(i));
    yahoo.screener
      .mockResolvedValueOnce({ total: YAHOO_SCREENER_MAX_PAGE_SIZE + 5, quotes: page0 })
      .mockResolvedValueOnce({ total: YAHOO_SCREENER_MAX_PAGE_SIZE + 5, quotes: [{}] });

    await expect(fetchMarketMovers("gainers", YAHOO_SCREENER_MAX_PAGE_SIZE + 5)).rejects.toThrow(
      `Yahoo screener quote ${YAHOO_SCREENER_MAX_PAGE_SIZE} was malformed`
    );
  });

  it("paginates past a shorter-than-requested page when Yahoo reports a higher total", async () => {
    const allQuotes = Array.from({ length: 150 }, (_, i) => makeScreenerQuote(i));
    yahoo.screener
      .mockResolvedValueOnce({ total: 150, quotes: allQuotes.slice(0, 100) })
      .mockResolvedValueOnce({ total: 150, quotes: allQuotes.slice(100, 150) });

    const result = await fetchMarketMovers("gainers", 150);
    expect(result).toHaveLength(150);
    expect(yahoo.screener).toHaveBeenCalledTimes(2);
    expect(yahoo.screener).toHaveBeenNthCalledWith(2, {
      scrIds: "day_gainers",
      count: YAHOO_SCREENER_MAX_PAGE_SIZE,
      start: 100,
    });
  });
});

describe("fetchNasdaqEarningsCalendar", () => {
  it("returns all cached rows with metadata when count is omitted", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          data: {
            headers: { symbol: "Symbol", name: "Company" },
            rows: Array.from({ length: 40 }, (_, i) => ({
              symbol: `SYM${i}`,
              name: `Company ${i}`,
            })),
          },
        }),
    });

    const result = await fetchNasdaqEarningsCalendar({ date: "2024-03-15" });

    expect(result.date).toBe("2024-03-15");
    expect(result.total).toBe(40);
    expect(result.offset).toBe(0);
    expect(result.truncated).toBe(false);
    expect(result.rows).toHaveLength(40);
    expect(result.rows[0]).toHaveProperty("symbol", "SYM0");
    expect(result.rows[39]).toHaveProperty("symbol", "SYM39");
    expect(result.rows[0]).toHaveProperty("date", "2024-03-15");
  });

  it("returns empty metadata object when API returns no rows", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ data: { rows: null, headers: null } }),
    });

    const result = await fetchNasdaqEarningsCalendar({ date: "2024-03-15" });
    expect(result).toEqual({
      date: "2024-03-15",
      total: 0,
      offset: 0,
      truncated: false,
      rows: [],
    });
  });

  it("throws when the API omits rows", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ data: {} }),
    });

    await expect(
      fetchNasdaqEarningsCalendar({ date: "2024-03-15" })
    ).rejects.toThrow("did not include a rows array");
  });

  it("supports offset and count pagination with accurate truncation metadata", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          data: {
            headers: { symbol: "Symbol" },
            rows: Array.from({ length: 10 }, (_, i) => ({
              symbol: `SYM${i}`,
            })),
          },
        }),
    });

    const page1 = await fetchNasdaqEarningsCalendar({ date: "2024-03-15", count: 4 });
    expect(page1.total).toBe(10);
    expect(page1.offset).toBe(0);
    expect(page1.truncated).toBe(true);
    expect(page1.rows.map((row) => row.symbol)).toEqual(["SYM0", "SYM1", "SYM2", "SYM3"]);

    const page2 = await fetchNasdaqEarningsCalendar({ date: "2024-03-15", offset: 4, count: 4 });
    expect(page2.total).toBe(10);
    expect(page2.offset).toBe(4);
    expect(page2.truncated).toBe(true);
    expect(page2.rows.map((row) => row.symbol)).toEqual(["SYM4", "SYM5", "SYM6", "SYM7"]);

    const page3 = await fetchNasdaqEarningsCalendar({ date: "2024-03-15", offset: 8, count: 4 });
    expect(page3.total).toBe(10);
    expect(page3.offset).toBe(8);
    expect(page3.truncated).toBe(false);
    expect(page3.rows.map((row) => row.symbol)).toEqual(["SYM8", "SYM9"]);

    const pastEnd = await fetchNasdaqEarningsCalendar({ date: "2024-03-15", offset: 20, count: 4 });
    expect(pastEnd.total).toBe(10);
    expect(pastEnd.offset).toBe(20);
    expect(pastEnd.truncated).toBe(false);
    expect(pastEnd.rows).toEqual([]);

    // All pages served from one cached NASDAQ fetch.
    expect(mockFetch).toHaveBeenCalledOnce();
  });

  it("filters by symbol case-insensitively across the full cached day", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          data: {
            rows: Array.from({ length: 40 }, (_, i) => ({
              symbol: i === 35 ? "NVDA" : `SYM${i}`,
              name: i === 35 ? "NVIDIA Corp" : `Company ${i}`,
            })),
          },
        }),
    });

    const found = await fetchNasdaqEarningsCalendar({ date: "2024-03-15", symbol: " nvda " });
    expect(found).toEqual({
      date: "2024-03-15",
      total: 1,
      offset: 0,
      truncated: false,
      rows: [
        {
          date: "2024-03-15",
          symbol: "NVDA",
          name: "NVIDIA Corp",
          time: undefined,
          quarter: undefined,
          epsForecast: undefined,
          lastYearEPS: undefined,
        },
      ],
    });

    const missing = await fetchNasdaqEarningsCalendar({ date: "2024-03-15", symbol: "MSFT" });
    expect(missing).toEqual({
      date: "2024-03-15",
      total: 0,
      offset: 0,
      truncated: false,
      rows: [],
    });

    expect(mockFetch).toHaveBeenCalledOnce();
  });

  it("rejects invalid count, offset, symbol, and date inputs", async () => {
    await expect(fetchNasdaqEarningsCalendar({ date: "2024-03-15", count: 0 })).rejects.toThrow(
      "Count must be a positive integer"
    );
    await expect(fetchNasdaqEarningsCalendar({ date: "2024-03-15", offset: -1 })).rejects.toThrow(
      "Offset must be a non-negative integer"
    );
    await expect(fetchNasdaqEarningsCalendar({ date: "2024-03-15", symbol: "   " })).rejects.toThrow(
      "Symbol filter cannot be empty"
    );
    await expect(fetchNasdaqEarningsCalendar({ date: "03/15/2024" })).rejects.toThrow(
      "Date must be in YYYY-MM-DD format"
    );
    await expect(fetchNasdaqEarningsCalendar({ date: "2026-02-30" })).rejects.toThrow(
      "Invalid date: 2026-02-30"
    );
  });
});

const MCP_URL = "https://investor-agent.example/mcp";

/** Makes one MCP request to the Worker, the way a hosted client does. */
async function callMcp(method: string, params = {}) {
  const response = await worker.fetch(new Request(MCP_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-06-18",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }));
  expect(response.status).toBe(200);
  expect(response.headers.get("access-control-allow-origin")).toBe("*");
  const event = (await response.text()).split("\n").find((line) => line.startsWith("data: "));
  return JSON.parse(event?.slice("data: ".length) ?? "null").result;
}

async function callTool(name: string, args = {}) {
  const result = await callMcp("tools/call", { name, arguments: args });
  return { isError: result.isError === true, text: String(result.content[0].text) };
}

/** The JSON inside a tool's XML wrapper. */
function payload(text: string) {
  return JSON.parse(text.replace(/^<\w+>|<\/\w+>$/g, ""));
}

describe("Worker", () => {
  it("answers health checks with security headers and rejects other methods/paths", async () => {
    const health = await worker.fetch(new Request("https://investor-agent.example/"));
    expect(health.status).toBe(200);
    expect(await health.text()).toBe("OK");
    expect(health.headers.get("cache-control")).toBe("no-store");
    expect(health.headers.get("x-content-type-options")).toBe("nosniff");
    expect(health.headers.get("referrer-policy")).toBe("no-referrer");
    expect(health.headers.get("permissions-policy")).toBe("camera=(), microphone=(), geolocation=()");
    expect(health.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");

    const head = await worker.fetch(new Request("https://investor-agent.example/", { method: "HEAD" }));
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");

    const postRoot = await worker.fetch(new Request("https://investor-agent.example/", { method: "POST" }));
    expect(postRoot.status).toBe(405);
    expect(postRoot.headers.get("allow")).toBe("GET, HEAD");

    const missing = await worker.fetch(new Request("https://investor-agent.example/other"));
    expect(missing.status).toBe(404);
    expect(missing.headers.get("x-content-type-options")).toBe("nosniff");
    expect(missing.headers.get("cache-control")).toBe("no-store");
  });

  it("lets browser-based clients connect", async () => {
    const preflight = await worker.fetch(new Request(MCP_URL, { method: "OPTIONS" }));
    expect(preflight.status).toBe(204);
    expect(preflight.ok).toBe(true);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    expect(preflight.headers.get("access-control-allow-headers")).toContain("MCP-Protocol-Version");
    expect(preflight.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("completes the initialize handshake with security and no-store headers", async () => {
    const response = await worker.fetch(new Request(MCP_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-06-18",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" },
        },
      }),
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    const event = (await response.text()).split("\n").find((line) => line.startsWith("data: "));
    const result = JSON.parse(event?.slice("data: ".length) ?? "null").result;
    expect(result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "investor-agent" } });
  });
});

describe("MCP server tool contracts", () => {
  it("exposes unbounded count on market_movers and pagination/filter inputs on earnings_calendar", async () => {
    const { tools } = await callMcp("tools/list");
    const properties = (name: string) =>
      tools.find((tool: { name: string }) => tool.name === name)?.inputSchema.properties;

    expect(tools.map((tool: { name: string }) => tool.name)).toEqual([
      "get_stock_info", "historical_prices", "get_options", "market_movers",
      "earnings_calendar", "fear_greed_index", "technical_indicator",
    ]);
    expect(properties("market_movers").count).toMatchObject({
      type: "integer",
      minimum: 1,
      maximum: Number.MAX_SAFE_INTEGER,
    });
    expect(properties("earnings_calendar")).toMatchObject({
      date: { type: "string" },
      symbol: { type: "string", minLength: 1 },
      offset: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      count: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    });
  });

  it("rejects arguments outside a tool's schema", async () => {
    const result = await callTool("market_movers", { count: 0 });
    expect(result.isError).toBe(true);
    expect(yahoo.screener).not.toHaveBeenCalled();

    const emptyModules = await callTool("get_stock_info", { symbol: "AAPL", modules: [] });
    expect(emptyModules.isError).toBe(true);
  });

  it("handles null openInterest and volume on option contracts from Yahoo", async () => {
    yahoo.options.mockResolvedValue({
      options: [{
        calls: [
          { strike: 100, openInterest: null, volume: null },
          { strike: 105, openInterest: 50, volume: 10 },
        ],
        puts: [
          { strike: 95, openInterest: null, volume: 20 },
        ],
      }],
    });

    const result = await callTool("get_options", { symbol: "AAPL", date: "2026-12-18" });
    expect(result.isError).toBe(false);
    const data = payload(result.text);
    expect(data.options[0].calls.map((c: { strike: number }) => c.strike)).toEqual([105, 100]);
    expect(data.options[0].puts.map((c: { strike: number }) => c.strike)).toEqual([95]);
  });

  it("reports a failed tool as an error result", async () => {
    yahoo.historical.mockRejectedValue(new Error("No data found, symbol may be delisted"));
    expect(await callTool("historical_prices", { symbol: "NOPE" })).toEqual({
      isError: true,
      text: "Error: No data found, symbol may be delisted",
    });
  });

  it("handles market_movers requests above 100 and full earnings_calendar reads over MCP", async () => {
    const totalMovers = 260;
    const allQuotes = Array.from({ length: totalMovers }, (_, i) => makeScreenerQuote(i));
    yahoo.screener.mockImplementation(({ start = 0, count }: { start?: number; count: number }) =>
      Promise.resolve({
        total: totalMovers,
        quotes: allQuotes.slice(start, start + count),
      })
    );
    mockFetch.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          data: {
            rows: Array.from({ length: 40 }, (_, i) => ({
              symbol: `EARN${i}`,
              name: `Issuer ${i}`,
            })),
          },
        }),
    });

    const movers = await callTool("market_movers", { category: "gainers", count: 260 });
    expect(movers.isError).toBe(false);
    expect(movers.text).toMatch(/^<market_movers>.*<\/market_movers>$/);
    expect(payload(movers.text)).toHaveLength(260);
    expect(payload(movers.text)[259]).toHaveProperty("Symbol", "SYM259");

    const earnings = await callTool("earnings_calendar", { date: "2024-03-15" });
    expect(earnings.isError).toBe(false);
    expect(payload(earnings.text)).toMatchObject({ date: "2024-03-15", total: 40, offset: 0, truncated: false });
    expect(payload(earnings.text).rows).toHaveLength(40);

    const filtered = await callTool("earnings_calendar", { date: "2024-03-15", symbol: "earn35" });
    expect(filtered.isError).toBe(false);
    expect(payload(filtered.text)).toMatchObject({ total: 1, truncated: false, rows: [{ symbol: "EARN35" }] });
  });
});

describe("calculateIndicator", () => {
  it("calculates SMA and returns raw numeric values", async () => {
    const history = Array.from({ length: 30 }, (_, i) => ({
      date: new Date(2024, 0, i + 1),
      open: 148 + i,
      high: 150 + i,
      low: 147 + i,
      close: 149 + i,
      volume: 1000000,
    }));
    yahoo.historical.mockResolvedValue(history);

    const result = await calculateIndicator(
      "AAPL",
      "SMA",
      { period1: "2023-01-01", timeperiod: 14 }
    );

    expect(Array.isArray(result)).toBe(true);
    const firstNonNull = result.find((v) => v.sma !== null);
    expect(firstNonNull?.sma).toEqual(expect.any(Number));
    expect(yahoo.historical).toHaveBeenCalledWith(
      "AAPL",
      expect.objectContaining({ period2: expect.any(String) })
    );
  });

  it("throws when insufficient data for indicator", async () => {
    yahoo.historical.mockResolvedValue([
      { date: new Date("2024-01-01"), open: 148, high: 150, low: 147, close: 149, volume: 1000 },
      { date: new Date("2024-01-02"), open: 149, high: 151, low: 148, close: 150, volume: 1100 },
    ]);

    await expect(
      calculateIndicator("AAPL", "SMA", { period1: "2023-01-01", timeperiod: 14 })
    ).rejects.toThrow("Insufficient data for SMA");
  });

  it("rejects missing close prices instead of treating them as zero", async () => {
    const history = Array.from({ length: 14 }, (_, i) => ({
      date: new Date(2024, 0, i + 1),
      open: 148 + i,
      high: 150 + i,
      low: 147 + i,
      close: i === 7 ? undefined : 149 + i,
      volume: 1000000,
    }));
    yahoo.historical.mockResolvedValue(history);

    await expect(
      calculateIndicator("AAPL", "SMA", { period1: "2023-01-01", timeperiod: 14 })
    ).rejects.toThrow("7.close: Invalid input: expected number, received undefined");
  });

  it("calculates MACD indicator", async () => {
    const history = Array.from({ length: 50 }, (_, i) => ({
      date: new Date(2024, 0, i + 1),
      close: 149 + i * 0.5,
      open: 148,
      high: 155,
      low: 145,
      volume: 1000000,
    }));
    yahoo.historical.mockResolvedValue(history);

    const result = await calculateIndicator(
      "AAPL",
      "MACD",
      { period1: "2023-01-01" }
    );

    const withValues = result.find((v) => v.macd !== null);
    expect(withValues).toBeDefined();
    expect(withValues).toHaveProperty("macd");
    expect(withValues).toHaveProperty("signal");
    expect(withValues).toHaveProperty("histogram");
  });

  it("calculates EMA indicator", async () => {
    const history = Array.from({ length: 30 }, (_, i) => ({
      date: new Date(2024, 0, i + 1),
      close: 149 + i * 0.3,
      open: 148,
      high: 155,
      low: 145,
      volume: 1000000,
    }));
    yahoo.historical.mockResolvedValue(history);

    const result = await calculateIndicator(
      "AAPL",
      "EMA",
      { period1: "2023-01-01", timeperiod: 14 }
    );

    expect(result.some((v) => v.ema !== null)).toBe(true);
    const firstNonNull = result.find((v) => v.ema !== null);
    expect(firstNonNull?.ema).toEqual(expect.any(Number));
  });

  it("calculates BBANDS indicator", async () => {
    const history = Array.from({ length: 30 }, (_, i) => ({
      date: new Date(2024, 0, i + 1),
      close: 149 + i * 0.5,
      open: 148,
      high: 155,
      low: 145,
      volume: 1000000,
    }));
    yahoo.historical.mockResolvedValue(history);

    const result = await calculateIndicator(
      "AAPL",
      "BBANDS",
      { period1: "2023-01-01", timeperiod: 14, nbdev: 2 }
    );

    const withValues = result.find((v) => v.upper !== null);
    expect(withValues).toBeDefined();
    expect(withValues).toHaveProperty("upper");
    expect(withValues).toHaveProperty("middle");
    expect(withValues).toHaveProperty("lower");
  });

  it("rejects invalid result counts, RSI period < 2, and inverted MACD periods", async () => {
    await expect(
      calculateIndicator("AAPL", "SMA", { period1: "2023-01-01", numResults: -1 })
    ).rejects.toThrow("numResults must be a positive integer");
    await expect(
      calculateIndicator("AAPL", "RSI", { period1: "2023-01-01", timeperiod: 1 })
    ).rejects.toThrow("RSI requires timeperiod >= 2");
    await expect(
      calculateIndicator("AAPL", "MACD", { period1: "2023-01-01", fastperiod: 26, slowperiod: 12 })
    ).rejects.toThrow("MACD fastperiod must be less than slowperiod");
  });

  it("normalizes ticker casing and whitespace in the indicator cache key", async () => {
    const history = Array.from({ length: 20 }, (_, i) => ({
      date: new Date(2024, 0, i + 1),
      close: 100 + i,
      open: 99 + i,
      high: 101 + i,
      low: 98 + i,
      volume: 1000000,
    }));
    yahoo.historical.mockResolvedValue(history);

    const first = await calculateIndicator(" aapl ", "SMA", {
      period1: "2024-01-01",
      period2: "2024-02-01",
      timeperiod: 5,
    });
    const second = await calculateIndicator("AAPL", "SMA", {
      period1: "2024-01-01",
      period2: "2024-02-01",
      timeperiod: 5,
    });

    expect(second).toEqual(first);
    expect(yahoo.historical).toHaveBeenCalledTimes(1);
    expect(yahoo.historical).toHaveBeenCalledWith("AAPL", expect.any(Object));
  });

  it("throws on unsupported indicator type", async () => {
    const history = Array.from({ length: 30 }, (_, i) => ({
      date: new Date(2024, 0, i + 1),
      close: 149 + i,
      open: 148,
      high: 155,
      low: 145,
      volume: 1000000,
    }));
    yahoo.historical.mockResolvedValue(history);

    // SAFETY: deliberately out-of-contract input — this test exists to prove the runtime
    // guard rejects indicators the IndicatorType union cannot express.
    await expect(
      calculateIndicator("AAPL", "INVALID" as never, { period1: "2023-01-01" })
    ).rejects.toThrow("Unsupported indicator");
  });
});
