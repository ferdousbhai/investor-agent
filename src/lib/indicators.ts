/**
 * Technical indicators over a series of closing prices. Each function returns one entry per
 * price, with `null` wherever the indicator does not yet have enough history.
 */

export interface MacdPoint {
  macd: number;
  signal: number;
  histogram: number;
}

export interface BollingerPoint {
  upper: number;
  middle: number;
  lower: number;
}

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** Applies `fn` to each trailing window of `period` values. */
function rolling<T>(values: number[], period: number, fn: (window: number[]) => T): (T | null)[] {
  return values.map((_, i) => (i + 1 < period ? null : fn(values.slice(i + 1 - period, i + 1))));
}

/** EMA seeded with the first value, including the warm-up entries that `ema` hides. */
function emaFromFirst(values: number[], period: number): number[] {
  const weight = 2 / (period + 1);
  let previous = values[0];
  return values.map((value) => (previous = value * weight + previous * (1 - weight)));
}

export function sma(values: number[], period: number): (number | null)[] {
  return rolling(values, period, mean);
}

export function ema(values: number[], period: number): (number | null)[] {
  return emaFromFirst(values, period).map((value, i) => (i + 1 < period ? null : value));
}

/** Wilder's smoothing: a simple average of the first `period` values, then a 1/period EMA. */
function wilder(values: number[], period: number): (number | null)[] {
  let previous: number | null = null;
  return sma(values, period).map((average, i) => {
    previous = previous === null ? average : (values[i] - previous) * (1 / period) + previous;
    return previous;
  });
}

export function rsi(values: number[], period: number): (number | null)[] {
  // One change is all gain or all loss, so a one-period RSI carries no information.
  if (period < 2) return values.map(() => null);

  const changes = values.slice(1).map((value, i) => value - values[i]);
  const gains = wilder(changes.map((change) => Math.max(change, 0)), period);
  const losses = wilder(changes.map((change) => Math.max(-change, 0)), period);
  const strength = gains.map((gain, i) => {
    const loss = losses[i];
    if (gain === null || loss === null) return null;
    if (gain === 0 && loss === 0) return 50;
    return loss === 0 ? 100 : 100 - 100 / (gain / loss + 1);
  });
  return values.length === 0 ? [] : [null, ...strength];
}

/** The signal line starts from the first MACD value, at the slow period's first full window. */
export function macd(
  values: number[],
  fastPeriod: number,
  slowPeriod: number,
  signalPeriod: number
): (MacdPoint | null)[] {
  const fast = emaFromFirst(values, fastPeriod);
  const slow = emaFromFirst(values, slowPeriod);
  const warmup = slowPeriod - 1;
  const line = fast.map((value, i) => value - slow[i]).slice(warmup);
  const signal = emaFromFirst(line, signalPeriod);
  return values.map((_, i) => {
    if (i < warmup) return null;
    const value = line[i - warmup];
    const signalValue = signal[i - warmup];
    return { macd: value, signal: signalValue, histogram: value - signalValue };
  });
}

/** Bands sit `deviations` population standard deviations either side of the moving average. */
export function bollingerBands(
  values: number[],
  period: number,
  deviations: number
): (BollingerPoint | null)[] {
  return rolling(values, period, (window) => {
    const middle = mean(window);
    const spread = Math.sqrt(mean(window.map((value) => (value - middle) ** 2))) * deviations;
    return { upper: middle + spread, middle, lower: middle - spread };
  });
}
