import type { NextFunction, Request, Response } from "express";

/**
 * Minimal fixed-window rate limiter (in-memory, per process).
 * Sufficient for a single-instance deployment; behind multiple replicas it
 * limits per instance, which still bounds abuse but not globally.
 */
export function rateLimit({ windowMs, max, prefix = "" }: { windowMs: number; max: number; prefix?: string }) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  // Audits/evals can switch limits off locally; production always enforces them.
  const disabled = process.env.DISABLE_RATE_LIMIT === "true" && process.env.NODE_ENV !== "production";
  return (req: Request, res: Response, next: NextFunction) => {
    if (disabled) { next(); return; }
    const now = Date.now();
    const key = `${prefix}:${req.ip ?? req.socket.remoteAddress ?? "unknown"}`;
    let entry = hits.get(key);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    if (hits.size > 10000) for (const [k, v] of hits) if (now >= v.resetAt) hits.delete(k);
    if (entry.count > max) {
      const retryAfterMs = Math.max(0, entry.resetAt - now);
      res.set("Retry-After", String(Math.ceil(retryAfterMs / 1000)));
      res.status(429).json({ error: { code: "RATE_LIMITED", message: "Too many requests. Try again later.", retry_after_ms: retryAfterMs } });
      return;
    }
    next();
  };
}
