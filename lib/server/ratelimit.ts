import "server-only";

import {
  GENERATION_LIMIT,
  RATE_WINDOW_SECONDS,
  redisConfigured,
} from "./config";

export interface RateLimitResult {
  allowed: boolean;
  /** Remaining quota after this call; null when the limiter is not active. */
  remaining: number | null;
}

/** Minimal Upstash Redis REST client (single-command POST endpoint). */
async function redisCommand(command: (string | number)[]): Promise<unknown> {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    throw new Error("Upstash Redis is not configured");
  }
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command.map(String)),
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Redis command failed with status ${res.status}`);
  }
  const data = (await res.json()) as { result?: unknown; error?: string };
  if (data.error) {
    throw new Error("Redis command returned an error");
  }
  return data.result;
}

function keyFor(ip: string): string {
  // Normalize to keep the key space tame.
  const safe = ip.replace(/[^a-zA-Z0-9:._-]/g, "_").slice(0, 64);
  return `vc:rl:${safe}`;
}

/**
 * Consume one unit of anonymous quota for this IP.
 * Fixed 24 h window: the window starts at the first request and the key
 * expires 24 h later.
 *
 * When Redis is not configured this returns unlimited — callers MUST gate
 * production traffic on `cloudReady()` / `redisConfigured()` first.
 */
export async function consumeQuota(ip: string): Promise<RateLimitResult> {
  if (!redisConfigured()) {
    return { allowed: true, remaining: null };
  }
  const key = keyFor(ip);
  const count = Number(await redisCommand(["INCR", key]));
  if (count === 1) {
    await redisCommand(["EXPIRE", key, RATE_WINDOW_SECONDS]);
  }
  return {
    allowed: count <= GENERATION_LIMIT,
    remaining: Math.max(0, GENERATION_LIMIT - count),
  };
}

/** Read the remaining quota without consuming any. */
export async function peekQuota(ip: string): Promise<number | null> {
  if (!redisConfigured()) return null;
  const raw = await redisCommand(["GET", keyFor(ip)]);
  const count = raw == null ? 0 : Number(raw);
  if (!Number.isFinite(count)) return null;
  return Math.max(0, GENERATION_LIMIT - count);
}
