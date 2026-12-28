import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearCache } from "../src/lib/cache.js";
import { getHistorical, getOptions, quoteSummary, resetYahooClient } from "../src/lib/yahoo.js";
import { createYahooClient, limitConcurrency, parseYahooJson } from "../src/lib/yahoo-client.js";
import { openYahooSession } from "../src/lib/yahoo-session.js";

interface SentRequest {
  method: string;
  url: URL;
  cookies: string;
  body: string | undefined;
}

type Reply = (request: SentRequest) => Response;

const QUOTE_PAGE = "https://finance.yahoo.com/quote/AAPL";
const A1 = "A1=visitor; Max-Age=31557600; Domain=.yahoo.com; Path=/; Secure";

let sent: SentRequest[] = [];

function page(status: number, headers: [string, string][] = [], body: string | null = null): Response {
  return new Response(body, { status, headers });
}

function json(body: string, status = 200): Response {
  return new Response(body, { status });
}

/** Stands in for Yahoo: session pages behave normally unless a test routes them itself. */
function stubYahoo(reply: Reply): void {
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    const request = {
      method: init.method ?? "GET",
      url,
      cookies: new Headers(init.headers).get("cookie") ?? "",
      body: init.body?.toString(),
    };
    sent.push(request);
    return reply(request);
  });
}

function withSession(reply: Reply): Reply {
  let crumbs = 0;
  return (request) => {
    if (request.url.href === QUOTE_PAGE) return page(301, [["location", `${QUOTE_PAGE}/`], ["set-cookie", A1]]);
    if (request.url.pathname === "/v1/test/getcrumb") return json(`crumb${++crumbs}`);
    return reply(request);
  };
}

const paths = () => sent.map(({ url }) => url.pathname);

beforeEach(() => {
  sent = [];
  clearCache();
  resetYahooClient();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("parseYahooJson", () => {
  it("unwraps raw values and turns empty objects into null", () => {
    expect(parseYahooJson('{"a":{"raw":0,"fmt":null},"b":{},"c":[{"raw":1.5,"fmt":"1.50"}],"d":[]}')).toEqual({
      a: 0, b: null, c: [1.5], d: [],
    });
  });

  it("decodes dates from epoch seconds, raw pairs, text, and lists", () => {
    const day = new Date("2026-09-30T00:00:00Z");
    expect(parseYahooJson(`{
      "endDate": {"raw": 1790726400, "fmt": "2026-09-30"},
      "reportDate": 1790726400,
      "startDate": "2026-09-30",
      "expireIsoDate": "2026-09-30T00:00:00Z",
      "earningsDate": [1790726400],
      "expirationDates": [],
      "exDividendDate": {},
      "dividendDate": null,
      "firstTradeDateMilliseconds": 1790726400000
    }`)).toEqual({
      endDate: day, reportDate: day, startDate: day, expireIsoDate: day, earningsDate: [day],
      expirationDates: [], exDividendDate: null, dividendDate: null, firstTradeDateMilliseconds: day,
    });
  });

  it("splits price ranges", () => {
    expect(parseYahooJson('{"fiftyTwoWeekRange":"243.42 - 360.83","regularMarketDayRange":"-1.5 - 2"}')).toEqual({
      fiftyTwoWeekRange: { low: 243.42, high: 360.83 },
      regularMarketDayRange: { low: -1.5, high: 2 },
    });
  });

  it("reads infinite ratios, which JSON output then renders as null", () => {
    expect(parseYahooJson('{"trailingPE":"Infinity","forwardPE":31.2}')).toEqual({ trailingPE: Infinity, forwardPE: 31.2 });
  });

  it("passes through share counts, unknown fields, and text it does not recognize", () => {
    const payload = {
      sharesShortPriorMonth: 144791472, type: "6-K/A", brandNew: { deep: [true, "x"] }, startDate: "soon",
    };
    expect(parseYahooJson(JSON.stringify(payload))).toEqual(payload);
  });
});

describe("Yahoo session", () => {
  it("opens one session and reuses its cookies and crumb", async () => {
    stubYahoo(withSession(() => json('{"quoteSummary":{"result":[{"price":{"symbol":"AAPL"}}],"error":null}}')));

    await quoteSummary("aapl", ["price", "earnings", "price"]);
    await quoteSummary("MSFT", ["price"]);

    expect(paths()).toEqual([
      "/quote/AAPL",
      "/v1/test/getcrumb",
      "/v10/finance/quoteSummary/AAPL",
      "/v10/finance/quoteSummary/MSFT",
    ]);
    expect(Object.fromEntries(sent[2].url.searchParams)).toEqual({
      formatted: "false", modules: "price,earnings", crumb: "crumb1",
    });
    expect(sent.map(({ cookies }) => cookies)).toEqual(["", "A1=visitor", "A1=visitor", "A1=visitor"]);
  });

  it("rejects empty quoteSummary modules before opening a session", async () => {
    stubYahoo(() => page(500));
    await expect(quoteSummary("AAPL", [])).rejects.toThrow("At least one module is required");
    expect(sent).toEqual([]);
  });

  it("opens a new session when Yahoo rejects an old crumb", async () => {
    let valid = "crumb1";
    stubYahoo(withSession(({ url }) =>
      url.searchParams.get("crumb") === valid
        ? json('{"optionChain":{"result":[{"options":[]}],"error":null}}')
        : json('{"finance":{"result":null,"error":{"code":"Unauthorized","description":"Invalid Crumb"}}}', 401)
    ));
    await getOptions("AAPL");
    valid = "crumb2";
    expect(await getOptions("MSFT")).toEqual({ options: [] });

    // A crumb that is refused even when new is reported, not retried forever.
    valid = "none";
    await expect(getOptions("TSLA")).rejects.toThrow("Invalid Crumb");
    expect(paths().filter((path) => path === "/v1/test/getcrumb")).toHaveLength(3);
  });

  it("fails clearly without cookies or a crumb", async () => {
    stubYahoo(() => page(200));
    await expect(openYahooSession()).rejects.toThrow("Yahoo did not set any session cookies");

    stubYahoo(({ url }) => (url.href === QUOTE_PAGE ? page(200, [["set-cookie", A1]]) : json("slow down", 429)));
    await expect(openYahooSession()).rejects.toThrow("Yahoo did not issue a crumb: HTTP 429");
  });

  // Modeled on exchanges recorded from the EU and UK.
  it("accepts the European cookie-consent form", async () => {
    const form = "https://consent.yahoo.com/v2/collectConsent?sessionId=3_cc";
    const replies = new Map<string, () => Response>([
      [`GET ${QUOTE_PAGE}`, () => page(307, [["location", "https://guce.yahoo.com/consent?done=x"], ["set-cookie", "GUCS=g; Max-Age=1800; Domain=.yahoo.com"]])],
      ["GET https://guce.yahoo.com/consent?done=x", () => page(302, [["location", form]])],
      [`GET ${form}`, () => page(200, [], `
        <input type="hidden" name="csrfToken" value="t&#x2F;k&amp;n">
        <input type="hidden" name="originalDoneUrl" value="${QUOTE_PAGE}?guccounter&#x3D;1">`)],
      [`POST ${form}`, () => page(302, [["location", "https://guce.yahoo.com/copyConsent?sessionId=3_cc"], ["set-cookie", "CFC=c; Domain=consent.yahoo.com"]])],
      ["GET https://guce.yahoo.com/copyConsent?sessionId=3_cc", () => page(302, [["location", `${QUOTE_PAGE}?guccounter=1`], ["set-cookie", A1], ["set-cookie", "GUCS=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Domain=yahoo.com"]])],
      [`GET ${QUOTE_PAGE}?guccounter=1`, () => page(301, [["location", `${QUOTE_PAGE}/`]])],
      ["GET https://query1.finance.yahoo.com/v1/test/getcrumb", () => json("eu-crumb")],
    ]);
    stubYahoo(({ method, url }) => replies.get(`${method} ${url}`)?.() ?? page(500));

    expect((await openYahooSession()).crumb).toBe("eu-crumb");
    expect(sent).toHaveLength(replies.size);
    expect([...new URLSearchParams(sent[3].body)]).toEqual([
      ["csrfToken", "t/k&n"],
      ["originalDoneUrl", `${QUOTE_PAGE}?guccounter=1`],
      ["agree", "agree"],
      ["agree", "agree"],
    ]);
    // Consent's own cookie stays on its host, and the expired one is gone.
    expect(sent.map(({ cookies }) => cookies)).toEqual(["", "GUCS=g", "GUCS=g", "GUCS=g", "GUCS=g", "A1=visitor", "A1=visitor"]);
  });

  it("gives up on endless consent redirects", async () => {
    stubYahoo(() => page(302, [["location", "https://guce.yahoo.com/consent"]]));
    await expect(openYahooSession()).rejects.toThrow("cookie consent did not finish");
  });

  it("never leaves Yahoo", async () => {
    for (const location of ["https://guce.yahoo.com.evil.example/", "http://guce.yahoo.com/consent"]) {
      stubYahoo(({ url }) => page(302, [["location", url.hostname === "guce.yahoo.com" ? location : "https://guce.yahoo.com/consent"]]));
      await expect(openYahooSession()).rejects.toThrow("unexpected address");
    }
    expect(sent.every(({ url }) => url.protocol === "https:" && url.hostname.endsWith(".yahoo.com"))).toBe(true);
  });
});

describe("Yahoo answers", () => {
  it("reports Yahoo's own error description", async () => {
    stubYahoo(withSession(() =>
      json('{"quoteSummary":{"result":null,"error":{"code":"Not Found","description":"Quote not found for symbol: NOPE"}}}', 404)
    ));
    await expect(quoteSummary("NOPE", ["price"])).rejects.toThrow("Quote not found for symbol: NOPE");
  });

  it("reports an unknown option symbol", async () => {
    stubYahoo(withSession(() => json('{"optionChain":{"result":[],"error":null}}')));
    await expect(getOptions("NOPE")).rejects.toThrow("Yahoo returned no data");
  });

  it("reports the status of answers that are not JSON", async () => {
    const client = createYahooClient();
    stubYahoo(withSession(() => json("Too Many Requests\r\n", 429)));
    await expect(client.options("AAPL")).rejects.toThrow("Yahoo answered HTTP 429");
    stubYahoo(withSession(() => json("<html>")));
    await expect(client.options("AAPL")).rejects.toThrow("Yahoo returned a malformed response");
  });

  it("asks for an option expiration in epoch seconds", async () => {
    stubYahoo(withSession(() => json('{"optionChain":{"result":[{"options":[]}],"error":null}}')));
    await getOptions("AAPL", { date: "2026-12-31" });
    expect(sent.at(-1)?.url.searchParams.get("date")).toBe("1798675200");
  });
});

describe("historical prices", () => {
  const query = { period1: "2026-01-01", period2: "2026-02-01", interval: "1d" } as const;

  function stubChart(quote: string, adjclose = '"adjclose":[{"adjclose":[9.5,null]}],'): void {
    stubYahoo(() => json(
      `{"chart":{"result":[{"timestamp":[1767225600,1767312000],"indicators":{${adjclose}"quote":[${quote}]}}],"error":null}}`
    ));
  }

  it("builds rows without a session and skips all-null padding", async () => {
    stubChart('{"open":[1,null],"high":[2,null],"low":[0.5,null],"close":[1.5,null],"volume":[100,null]}');
    expect(await getHistorical("aapl", query)).toEqual([
      { date: new Date("2026-01-01T00:00:00Z"), open: 1, high: 2, low: 0.5, close: 1.5, volume: 100, adjClose: 9.5 },
    ]);
    expect(paths()).toEqual(["/v8/finance/chart/AAPL"]);
    expect(Object.fromEntries(sent[0].url.searchParams)).toMatchObject({
      period1: "1767225600", period2: "1769904000", interval: "1d",
    });
  });

  it("omits adjusted closes that Yahoo does not send and URL-encodes symbols", async () => {
    stubChart('{"open":[1,2],"high":[2,3],"low":[0.5,1],"close":[1.5,2],"volume":[100,0]}', "");
    const rows = await getHistorical("ES=F", query);
    expect(rows).toHaveLength(2);
    expect(rows[0]).not.toHaveProperty("adjClose");
    expect(paths()).toEqual(["/v8/finance/chart/ES%3DF"]);
  });

  it("rejects partly null and missing prices instead of dropping the day", async () => {
    stubChart('{"open":[1,2],"high":[2,null],"low":[0.5,1],"close":[1.5,2],"volume":[100,0]}', "");
    await expect(getHistorical("AAPL", query)).rejects.toThrow("1.high: Invalid input: expected number, received null");
    stubChart('{"open":[1,2],"high":[2,3],"low":[0.5,1],"close":[1.5],"volume":[100,0]}', "");
    await expect(getHistorical("AAPL", query)).rejects.toThrow("1.close: Invalid input: expected number");
  });

  it("returns no rows when Yahoo has no prices for the range", async () => {
    stubYahoo(() => json('{"chart":{"result":[{"indicators":{"quote":[{}],"adjclose":[{}]}}],"error":null}}'));
    expect(await getHistorical("AAPL", query)).toEqual([]);
  });

  it("rejects impossible and reversed date ranges before asking Yahoo", async () => {
    stubYahoo(() => page(500));
    await expect(getHistorical("AAPL", { ...query, period2: query.period1 })).rejects.toThrow("cannot be the same date");
    await expect(getHistorical("AAPL", { ...query, period1: "2026-03-01", period2: "2026-02-01" })).rejects.toThrow("period1 must be earlier than period2");
    await expect(getHistorical("AAPL", { ...query, period1: "2026-13-45" })).rejects.toThrow("Invalid date: 2026-13-45");
    await expect(getHistorical("AAPL", { ...query, period1: "2026-02-30" })).rejects.toThrow("Invalid date: 2026-02-30");
    expect(sent).toEqual([]);
  });
});

describe("limitConcurrency", () => {
  it("runs at most the given number of tasks at once, through failures", async () => {
    const limit = limitConcurrency(2);
    let running = 0;
    let most = 0;
    const results = await Promise.allSettled(Array.from({ length: 7 }, (_, i) => limit(async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running--;
      if (i === 3) throw new Error("failed");
      return i;
    })));
    expect(most).toBe(2);
    expect(results.map(({ status }) => status === "fulfilled")).toEqual([true, true, true, false, true, true, true]);
  });
});
