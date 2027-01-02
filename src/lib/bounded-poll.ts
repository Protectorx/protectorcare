import { useEffect, useRef } from "react";

export type PollSignal = {
  /** Set when the poller is stopped, hidden or offline. */
  readonly cancelled: boolean;
};

type PollOptions = {
  /** Delay after a successful poll. */
  intervalMs: number;
  /** Longest delay after consecutive failures. */
  maxBackoffMs?: number;
  /** Do not poll while the document is hidden. Defaults to true. */
  pauseWhenHidden?: boolean;
  /** Do not poll while the browser is offline. Defaults to true. */
  pauseWhenOffline?: boolean;
  /** Run immediately when started and whenever polling resumes. Defaults to true. */
  immediate?: boolean;
  /** Test/browser event targets; defaults to window and document. */
  eventTarget?: Pick<Window, "addEventListener" | "removeEventListener">;
  documentTarget?: Pick<Document, "addEventListener" | "removeEventListener" | "hidden">;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
  isOnline?: () => boolean;
};

export type BoundedPoller = {
  /** Stop permanently, remove every listener and cancel the pending timer. */
  stop: () => void;
  /** Ask for an immediate poll without waiting for the current timer. */
  refresh: () => void;
};

const clampInteger = (value: number, name: string, minimum: number) => {
  if (!Number.isFinite(value) || value < minimum) throw new Error(`${name} must be at least ${minimum}`);
  return Math.floor(value);
};

/**
 * A bounded, self-cleaning alternative to a Realtime subscription.
 *
 * There is at most one request and one timer at a time. Failures back off to
 * maxBackoffMs; success resets the delay. Hidden/offline tabs create no
 * requests, and resume with one immediate refresh. A stopped poller never
 * invokes the task again.
 */
export function createBoundedPoller(
  task: (signal: PollSignal) => void | Promise<void>,
  options: PollOptions,
): BoundedPoller {
  const intervalMs = clampInteger(options.intervalMs, "intervalMs", 1);
  const maxBackoffMs = clampInteger(options.maxBackoffMs ?? 120_000, "maxBackoffMs", intervalMs);
  const pauseWhenHidden = options.pauseWhenHidden ?? true;
  const pauseWhenOffline = options.pauseWhenOffline ?? true;
  const immediate = options.immediate ?? true;
  const events = options.eventTarget ?? window;
  const doc = options.documentTarget ?? document;
  const later = options.setTimeoutFn ?? setTimeout;
  const cancelTimer = options.clearTimeoutFn ?? clearTimeout;
  const isOnline = options.isOnline ?? (() => navigator.onLine);
  let stopped = false;
  let running = false;
  let again = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const paused = () =>
    stopped || (pauseWhenHidden && doc.hidden) || (pauseWhenOffline && !isOnline());
  const signal = { get cancelled() { return paused(); } };

  const clear = () => {
    if (timer !== undefined) cancelTimer(timer);
    timer = undefined;
  };

  const schedule = (delay: number) => {
    clear();
    if (paused()) return;
    timer = later(() => {
      timer = undefined;
      void run();
    }, delay);
  };

  const run = async () => {
    if (stopped || paused()) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      await task(signal);
      if (!signal.cancelled) failures = 0;
    } catch {
      // The task owns user-visible error state. This catch prevents a rejected
      // fire-and-forget poll and applies the shared bounded backoff.
      failures += 1;
    } finally {
      running = false;
      if (stopped) return;
      if (again) {
        again = false;
        schedule(0);
      } else {
        const delay = failures === 0
          ? intervalMs
          : Math.min(maxBackoffMs, intervalMs * 2 ** Math.min(failures - 1, 16));
        schedule(delay);
      }
    }
  };

  const resume = () => {
    if (!paused()) schedule(0);
  };
  const visibility = () => {
    if (paused()) clear();
    else resume();
  };
  const online = () => resume();
  const offline = () => clear();

  if (pauseWhenHidden) doc.addEventListener("visibilitychange", visibility);
  if (pauseWhenOffline) {
    events.addEventListener("online", online);
    events.addEventListener("offline", offline);
  }
  if (immediate) schedule(0);
  else schedule(intervalMs);

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      clear();
      doc.removeEventListener("visibilitychange", visibility);
      events.removeEventListener("online", online);
      events.removeEventListener("offline", offline);
    },
    refresh: () => schedule(0),
  };
}

/** React lifecycle wrapper. The latest callback is used without restarting the timer. */
export function useBoundedPolling(
  task: (signal: PollSignal) => void | Promise<void>,
  options: PollOptions & { enabled?: boolean },
) {
  const latest = useRef(task);
  latest.current = task;
  const enabled = options.enabled ?? true;
  const intervalMs = options.intervalMs;
  const maxBackoffMs = options.maxBackoffMs;
  const pauseWhenHidden = options.pauseWhenHidden;
  const pauseWhenOffline = options.pauseWhenOffline;
  const immediate = options.immediate;

  useEffect(() => {
    if (!enabled) return;
    const poller = createBoundedPoller((signal) => latest.current(signal), {
      intervalMs,
      maxBackoffMs,
      pauseWhenHidden,
      pauseWhenOffline,
      immediate,
    });
    return poller.stop;
  }, [enabled, intervalMs, maxBackoffMs, pauseWhenHidden, pauseWhenOffline, immediate]);
}
