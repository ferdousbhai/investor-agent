import type { ZodError } from "zod";

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;

/**
 * Yahoo concatenates the symbol straight into its request path without escaping, so this
 * allowlist is the only boundary between a tool argument and the outbound URL. The set
 * covers every shape the upstream uses: ^GSPC, ES=F, BRK-B, BTC-USD, 7203.T.
 */
const TICKER_PATTERN = /^[A-Z0-9.^=-]{1,20}$/u;
const HAS_ALPHANUMERIC = /[A-Z0-9]/u;

export function validateTicker(ticker: string): string {
  const cleaned = ticker.toUpperCase().trim();
  if (!cleaned) throw new Error("Ticker symbol cannot be empty");
  if (!TICKER_PATTERN.test(cleaned) || !HAS_ALPHANUMERIC.test(cleaned) || cleaned.includes("..")) {
    throw new Error("Invalid ticker symbol");
  }
  return cleaned;
}

export function parseIsoDate(date: string): number {
  if (!ISO_DATE.test(date)) throw new Error(`Invalid date: ${date}`);
  const milliseconds = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(milliseconds) || new Date(milliseconds).toISOString().slice(0, 10) !== date) {
    throw new Error(`Invalid date: ${date}`);
  }
  return milliseconds;
}

export function describeSchemaError(error: ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "response"}: ${issue.message}`)
    .join("; ");
}
