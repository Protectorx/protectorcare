import { processSyncQueue } from "@/lib/offline/sync-engine";

interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  onRetry?: (attempt: number, error: unknown) => void;
  onExhausted?: (error: unknown) => void;
}

const DEFAULT_OPTIONS: Required<Omit<RetryOptions, "onRetry" | "onExhausted">> = {
  maxRetries: 5,
  baseDelayMs: 1000,
  maxDelayMs: 30000,
};

function getBackoffDelay(attempt: number, baseMs: number, maxMs: number): number {
  const delay = baseMs * Math.pow(2, attempt) + Math.random() * 500;
  return Math.min(delay, maxMs);
}

/**
 * Execute an async function with exponential backoff retry.
 * Does NOT modify core sync engine — wraps it.
 */
export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  options?: RetryOptions
): Promise<T> {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  let lastError: unknown;

  for (let attempt = 0; attempt <= opts.maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt < opts.maxRetries) {
        const delay = getBackoffDelay(attempt, opts.baseDelayMs, opts.maxDelayMs);
        opts.onRetry?.(attempt + 1, err);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }

  opts.onExhausted?.(lastError);
  throw lastError;
}

/**
 * Retry the sync queue processing with exponential backoff.
 * Wraps the existing processSyncQueue without modifying it.
 */
export async function retrySyncQueue(options?: RetryOptions): Promise<void> {
  await retryWithBackoff(() => processSyncQueue(), {
    maxRetries: 5,
    baseDelayMs: 2000,
    ...options,
    onRetry: (attempt, err) => {
      console.warn(`[RetryQueue] Sync attempt ${attempt} failed:`, err);
      options?.onRetry?.(attempt, err);
    },
    onExhausted: (err) => {
      console.error("[RetryQueue] All sync retries exhausted:", err);
      options?.onExhausted?.(err);
    },
  });
}
