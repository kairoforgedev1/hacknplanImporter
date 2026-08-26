export interface HacknPlanClock {
  now(): number;
  sleep(delayMs: number, signal?: AbortSignal): Promise<void>;
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemClock: HacknPlanClock = {
  now: () => Date.now(),
  sleep: async (delayMs, signal) => {
    if (signal?.aborted === true) {
      throw abortReason(signal);
    }
    if (delayMs <= 0) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const timer = globalThis.setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, delayMs);
      const onAbort = (): void => {
        globalThis.clearTimeout(timer);
        reject(abortReason(signal));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  },
  setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

interface QueueEntry {
  task: () => Promise<unknown>;
  signal: AbortSignal | undefined;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

export interface RequestSchedulerOptions {
  requestsPerSecond?: number;
  maxConcurrency?: number;
  clock?: HacknPlanClock;
}

/**
 * FIFO start-rate limiter. Slots are reserved before sleeping, so even when
 * concurrency is greater than one, request starts remain evenly spaced.
 */
export class RequestScheduler {
  private readonly intervalMs: number;
  private readonly maxConcurrency: number;
  private readonly clock: HacknPlanClock;
  private readonly queue: QueueEntry[] = [];
  private activeCount = 0;
  private nextStartAt = 0;

  constructor(options: RequestSchedulerOptions = {}) {
    const requestsPerSecond = options.requestsPerSecond ?? 4;
    const maxConcurrency = options.maxConcurrency ?? 1;
    if (!Number.isFinite(requestsPerSecond) || requestsPerSecond <= 0 || requestsPerSecond > 4) {
      throw new RangeError("requestsPerSecond must be greater than 0 and no greater than 4.");
    }
    if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 4) {
      throw new RangeError("maxConcurrency must be an integer from 1 through 4.");
    }
    this.intervalMs = 1_000 / requestsPerSecond;
    this.maxConcurrency = maxConcurrency;
    this.clock = options.clock ?? systemClock;
  }

  schedule<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted === true) {
      return Promise.reject(abortReason(signal));
    }
    return new Promise<T>((resolve, reject) => {
      this.queue.push({
        task,
        signal,
        resolve: (value) => resolve(value as T),
        reject,
      });
      this.pump();
    });
  }

  private pump(): void {
    while (this.activeCount < this.maxConcurrency && this.queue.length > 0) {
      const entry = this.queue.shift();
      if (entry === undefined) {
        return;
      }
      const now = this.clock.now();
      const startAt = Math.max(now, this.nextStartAt);
      this.nextStartAt = startAt + this.intervalMs;
      this.activeCount += 1;
      void this.run(entry, startAt);
    }
  }

  private async run(entry: QueueEntry, startAt: number): Promise<void> {
    try {
      await this.clock.sleep(Math.max(0, startAt - this.clock.now()), entry.signal);
      if (entry.signal?.aborted === true) {
        throw abortReason(entry.signal);
      }
      entry.resolve(await entry.task());
    } catch (error) {
      entry.reject(error);
    } finally {
      this.activeCount -= 1;
      this.pump();
    }
  }
}

function abortReason(signal: AbortSignal | undefined): unknown {
  if (signal?.reason !== undefined) {
    return signal.reason;
  }
  return new DOMException("The operation was aborted.", "AbortError");
}
