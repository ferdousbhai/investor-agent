import { describe, expect, it } from "vitest";
import { bollingerBands, ema, macd, rsi, sma } from "../src/lib/indicators.js";

const CLOSES = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03];
const warmup = (length: number) => Array.from({ length }, () => null);

// Expected series are the exact output of trading-signals 8.4.1, which these functions replaced.
describe("indicators match trading-signals bit for bit", () => {
  it("SMA", () => {
    expect(sma(CLOSES, 5)).toStrictEqual([
      ...warmup(4),
      44.104,
      44.202,
      44.40399999999999,
      44.657999999999994,
      45.104,
      45.45400000000001,
      45.666,
      45.852000000000004,
    ]);
  });

  it("EMA", () => {
    expect(ema(CLOSES, 5)).toStrictEqual([
      ...warmup(4),
      44.12160493827161,
      44.357736625514406,
      44.60515775034294,
      44.87677183356196,
      45.19784788904131,
      45.49189859269421,
      45.62459906179615,
      45.7597327078641,
    ]);
  });

  it("RSI", () => {
    expect(rsi(CLOSES, 5)).toStrictEqual([
      ...warmup(5),
      61.835748792270444,
      67.1858774662513,
      72.82889079965607,
      78.80794701986757,
      81.68646769052445,
      72.00755134174017,
      74.76189319536775,
    ]);
  });

  it("MACD", () => {
    expect(macd(CLOSES, 3, 6, 4)).toStrictEqual([
      ...warmup(5),
      { macd: 0.13839417727732695, signal: 0.13839417727732695, histogram: 0 },
      { macd: 0.2335181623409497, signal: 0.17644377130277605, histogram: 0.05707439103817363 },
      { macd: 0.30270270524353293, signal: 0.2269473448790788, histogram: 0.07575536036445413 },
      { macd: 0.374168226959668, signal: 0.28583569771131445, histogram: 0.08833252924835355 },
      { macd: 0.39766759514975547, signal: 0.3305684566866909, histogram: 0.06709913846306459 },
      { macd: 0.3085362844819741, signal: 0.3217555878048042, histogram: -0.013219303322830056 },
      { macd: 0.26262706146033565, signal: 0.29810417726701677, histogram: -0.035477115806681114 },
    ]);
  });

  it("Bollinger Bands", () => {
    expect(bollingerBands(CLOSES, 5, 2)).toStrictEqual([
      ...warmup(4),
      { upper: 44.63550352773994, middle: 44.104, lower: 43.572496472260056 },
      { upper: 44.99015226955202, middle: 44.202, lower: 43.413847730447976 },
      { upper: 45.44949318505669, middle: 44.40399999999999, lower: 43.35850681494329 },
      { upper: 45.926536164246016, middle: 44.657999999999994, lower: 43.38946383575397 },
      { upper: 46.129951265899116, middle: 45.104, lower: 44.07804873410088 },
      { upper: 46.373443309834826, middle: 45.45400000000001, lower: 44.53455669016519 },
      { upper: 46.377460469738125, middle: 45.666, lower: 44.95453953026187 },
      { upper: 46.31837324108486, middle: 45.852000000000004, lower: 45.385626758915144 },
    ]);
  });
});

describe("indicator definitions", () => {
  it("averages each full window", () => {
    expect(sma([1, 2, 3, 4], 2)).toEqual([null, 1.5, 2.5, 3.5]);
  });

  it("weights new prices by 2 / (period + 1)", () => {
    // Weight 0.5: 2, then 4 * 0.5 + 2 * 0.5, then 8 * 0.5 + 3 * 0.5.
    expect(ema([2, 4, 8], 3)).toEqual([null, null, 5.5]);
  });

  it("keeps RSI between 0 and 100, neutral on flat prices, and needs period + 1 prices", () => {
    expect(rsi([1, 2, 3], 2)).toEqual([null, null, 100]);
    expect(rsi([3, 2, 1], 2)).toEqual([null, null, 0]);
    expect(rsi([1, 2, 1], 2)).toEqual([null, null, 50]);
    expect(rsi([5, 5, 5, 5], 2)).toEqual([null, null, 50, 50]);
    expect(rsi([1, 2], 2)).toEqual([null, null]);
  });

  it("collapses to the price when it never moves", () => {
    const flat = [5, 5, 5];
    expect(bollingerBands(flat, 2, 2)).toEqual([
      null,
      { upper: 5, middle: 5, lower: 5 },
      { upper: 5, middle: 5, lower: 5 },
    ]);
    expect(macd(flat, 1, 2, 2).at(-1)).toEqual({ macd: 0, signal: 0, histogram: 0 });
  });

  it("uses the population standard deviation for Bollinger Bands", () => {
    expect(bollingerBands([1, 3], 2, 3)).toEqual([null, { upper: 5, middle: 2, lower: -1 }]);
  });

  it("returns only nulls until a window fills, and nothing for no prices", () => {
    expect(sma([1, 2], 3)).toEqual([null, null]);
    expect(macd([1, 2], 1, 3, 1)).toEqual([null, null]);
    for (const series of [sma([], 2), ema([], 2), rsi([], 2), macd([], 1, 2, 1), bollingerBands([], 2, 2)]) {
      expect(series).toEqual([]);
    }
  });
});
