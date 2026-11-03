import type { RequestHandler } from 'express';
import { HttpError } from './errors';
import { redis } from './redis';

/**
 * Fixed-window limiter backed by Redis, so the limit holds across several API processes.
 * Used on the unauthenticated credential endpoints, where every attempt costs a password hash.
 */
export function rateLimit(opts: { name: string; limit: number; windowSeconds: number }): RequestHandler {
  return async (req, res, next) => {
    const key = `rlauth:${opts.name}:${req.ip ?? 'unknown'}`;
    const attempts = await redis.incr(key);
    if (attempts === 1) await redis.expire(key, opts.windowSeconds);
    if (attempts > opts.limit) {
      const retry = Math.max(await redis.ttl(key), 1);
      res.setHeader('Retry-After', String(retry));
      throw new HttpError(429, 'RATE_LIMITED', `Too many attempts. Try again in ${retry} seconds.`);
    }
    next();
  };
}
