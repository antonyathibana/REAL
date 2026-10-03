import { rateLimits, type RateLimitName } from '@app/config';
import { deps } from './deps';
import { Errors } from './errors';

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetSec: number;
}

/**
 * Fixed-window counter in Redis. INCR + PEXPIRE(NX) run in one MULTI so a
 * crash can never leave a counter without an expiry.
 */
export async function consume(key: string, limit: number, windowSec: number): Promise<RateLimitResult> {
  const redisKey = `rl:${key}`;
  const results = await deps.redis.multi().incr(redisKey).pexpire(redisKey, windowSec * 1000, 'NX').pttl(redisKey).exec();
  const count = Number(results?.[0]?.[1] ?? 0);
  const ttlMs = Number(results?.[2]?.[1] ?? windowSec * 1000);
  return {
    allowed: count <= limit,
    limit,
    remaining: Math.max(0, limit - count),
    resetSec: Math.max(1, Math.ceil((ttlMs > 0 ? ttlMs : windowSec * 1000) / 1000)),
  };
}

/** Enforce a named limit for `subject` (an IP, a user id, an identifier…). */
export async function enforceRateLimit(name: RateLimitName, subject: string): Promise<RateLimitResult | null> {
  if (!deps.flags.rateLimit) return null;
  const { limit, windowSec } = rateLimits[name];
  const result = await consume(`${name}:${subject}`, limit, windowSec);
  if (!result.allowed) throw Errors.rateLimited(result.resetSec);
  return result;
}

export async function resetRateLimit(name: RateLimitName, subject: string): Promise<void> {
  await deps.redis.del(`rl:${name}:${subject}`);
}
