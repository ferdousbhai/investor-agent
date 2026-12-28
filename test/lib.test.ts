import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { parseIsoDate, validateTicker } from "../src/lib/validation.js";
import { withRetry } from "../src/lib/retry.js";
import { getOrFetch } from "../src/lib/cache.js";

describe("validateTicker", () => {
  it("uppercases and trims ticker", () => {
    expect(validateTicker(" aapl ")).toBe("AAPL");
  });

  it("throws on whitespace-only string", () => {
    expect(() => validateTicker("   ")).toThrow("Ticker symbol cannot be empty");
  });

  it("rejects path-traversal dot segments and punctuation-only tickers", () => {
    for (const bad of [".", "..", "A..B", "---", "^^^", "==="]) {
      expect(() => validateTicker(bad)).toThrow("Invalid ticker symbol");
    }
    expect(validateTicker("^gspc")).toBe("^GSPC");
    expect(validateTicker("es=f")).toBe("ES=F");
    expect(validateTicker("brk.b")).toBe("BRK.B");
    expect(validateTicker("7203.t")).toBe("7203.T");
  });
});

describe("parseIsoDate", () => {
  it("parses valid calendar dates including leap days", () => {
    expect(parseIsoDate("2024-02-29")).toBe(Date.UTC(2024, 1, 29));
  });

  it("rejects impossible calendar dates instead of rolling them over", () => {
    for (const bad of ["2026-02-29", "2026-02-30", "2026-04-31", "2026-13-01", "not-a-date"]) {
      expect(() => parseIsoDate(bad)).toThrow(`Invalid date: ${bad}`);
    }
  });
});

describe("withRetry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("returns result on first success", async () => {
    const fn = vi.fn().mockResolvedValue("ok");
    const result = await withRetry(fn);
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("retries on retryable error and succeeds", async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new Error("rate limit exceeded"))
      .mockResolvedValue("ok");

    const promise = withRetry(fn, { initialDelayMs: 10, maxAttempts: 3 });

    await vi.advanceTimersByTimeAsync(50);

    const result = await promise;
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("retries on 429 and network markers", async () => {
    for (const message of ["HTTP 429: Too Many Requests", "network failure"]) {
      const fn = vi.fn().mockRejectedValueOnce(new Error(message)).mockResolvedValue("ok");

      const promise = withRetry(fn, { initialDelayMs: 10, maxAttempts: 3 });

      await vi.advanceTimersByTimeAsync(50);

      const result = await promise;
      expect(result).toBe("ok");
      expect(fn).toHaveBeenCalledTimes(2);
    }
  });

  it("throws after max attempts exhausted", async () => {
    const fn = vi.fn().mockRejectedValue(new Error("503 service unavailable"));

    const promise = withRetry(fn, {
      maxAttempts: 3,
      initialDelayMs: 10,
    });

    promise.catch(() => {});

    await vi.runAllTimersAsync();

    await expect(promise).rejects.toThrow("503 service unavailable");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("does not retry on non-retryable error", async () => {
    const fn = vi.fn().mockRejectedValue(new Error("Invalid ticker symbol"));

    await expect(
      withRetry(fn, { maxAttempts: 3, initialDelayMs: 10 })
    ).rejects.toThrow("Invalid ticker symbol");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("times out a hung attempt and retries", async () => {
    const fn = vi
      .fn()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValue("ok");

    const promise = withRetry(fn, {
      maxAttempts: 2,
      initialDelayMs: 10,
      attemptTimeoutMs: 50,
    });

    await vi.advanceTimersByTimeAsync(100);

    const result = await promise;
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
  });

  afterEach(() => {
    vi.useRealTimers();
  });
});

describe("getOrFetch", () => {
  it("returns fetcher result on cache miss", async () => {
    const fetcher = vi.fn().mockResolvedValue({ ticker: "AAPL", price: 150 });
    const result = await getOrFetch("test-miss", fetcher, 300);
    expect(result).toEqual({ ticker: "AAPL", price: 150 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("returns cached value on cache hit", async () => {
    const key = "test-hit";
    const fetcher1 = vi.fn().mockResolvedValue("first");
    const fetcher2 = vi.fn().mockResolvedValue("second");

    await getOrFetch(key, fetcher1, 300);
    const result = await getOrFetch(key, fetcher2, 300);

    expect(result).toBe("first");
    expect(fetcher2).not.toHaveBeenCalled();
  });
});
