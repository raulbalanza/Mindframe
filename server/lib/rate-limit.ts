import { TRPCError } from "@trpc/server";

/** Counts attempts per key in fixed windows, in memory. Enough for a single-process deployment. */
export class RateLimiter {
  private windows = new Map<string, { count: number; resetAt: number }>();

  constructor(private now: () => number = Date.now) {}

  hit(key: string, limit: number, windowMs: number): void {
    const now = this.now();
    if (this.windows.size > 10_000) {
      for (const [entry, window] of this.windows) if (window.resetAt <= now) this.windows.delete(entry);
    }
    const window = this.windows.get(key);
    if (!window || window.resetAt <= now) {
      this.windows.set(key, { count: 1, resetAt: now + windowMs });
      return;
    }
    window.count += 1;
    if (window.count > limit) {
      const minutes = Math.ceil((window.resetAt - now) / 60_000);
      throw new TRPCError({
        code: "TOO_MANY_REQUESTS",
        message: `Too many attempts. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
      });
    }
  }

  clear(key: string): void {
    this.windows.delete(key);
  }
}
