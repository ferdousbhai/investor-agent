export async function withRetry<T>(
  fn: () => Promise<T>,
  opts: {
    maxAttempts?: number;
    initialDelayMs?: number;
    attemptTimeoutMs?: number;
  } = {}
): Promise<T> {
  const { maxAttempts = 3, initialDelayMs = 2000, attemptTimeoutMs } = opts;

  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error(`maxAttempts must be a positive integer (received ${String(maxAttempts)})`);
  }
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await withTimeout(fn(), attemptTimeoutMs);
    } catch (error) {
      if (attempt === maxAttempts || !isRetryableFailure(String(error).toLowerCase())) {
        throw error;
      }
      const delay = Math.min(initialDelayMs * 2 ** (attempt - 1), 30000);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw new Error("withRetry exhausted attempts unexpectedly");
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs?: number): Promise<T> {
  if (timeoutMs == null) return promise;

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs);
  });

  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

const RETRYABLE_MARKERS = [
  "rate limit",
  "too many requests",
  "temporarily blocked",
  "timeout",
  "connection",
  "network",
  "429",
  "502",
  "503",
  "504",
] as const;

function isRetryableFailure(description: string): boolean {
  return RETRYABLE_MARKERS.some((marker) => description.includes(marker));
}
