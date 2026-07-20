import "server-only";

/** Anonymous quota: generations per IP per rolling window. */
export const GENERATION_LIMIT = 3;
/** Rate-limit window in seconds (24 h). */
export const RATE_WINDOW_SECONDS = 24 * 60 * 60;

export function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}

export function replicateConfigured(): boolean {
  return Boolean(
    process.env.REPLICATE_API_TOKEN && process.env.REPLICATE_MODEL_VERSION
  );
}

export function falConfigured(): boolean {
  return Boolean(process.env.FAL_KEY);
}

/** True when at least one cloud generation provider is configured. */
export function providerConfigured(): boolean {
  return falConfigured() || replicateConfigured();
}

/**
 * Which provider new generations should use.
 * GENERATION_PROVIDER can force "fal" or "replicate"; otherwise fal wins
 * when configured (its SDXL ControlNet Union follows poses far better than
 * anything we validated on Replicate).
 */
export function activeProvider(): "fal" | "replicate" | null {
  const forced = process.env.GENERATION_PROVIDER;
  if (forced === "fal") return falConfigured() ? "fal" : null;
  if (forced === "replicate") return replicateConfigured() ? "replicate" : null;
  if (falConfigured()) return "fal";
  if (replicateConfigured()) return "replicate";
  return null;
}

export function redisConfigured(): boolean {
  return Boolean(
    process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN
  );
}

/**
 * Explicit opt-out of anonymous rate limiting (DISABLE_RATE_LIMIT=1).
 * Every generation spends real provider credit, so leaving this on for a
 * public deployment exposes your card to unlimited anonymous spend — it
 * exists for pre-launch testing and must be removed before going public.
 */
export function rateLimitDisabled(): boolean {
  return process.env.DISABLE_RATE_LIMIT === "1";
}

/**
 * Cloud generation is usable only when a provider is configured AND, in
 * production, the rate limiter is configured too. A production deployment
 * without Redis must refuse to generate rather than run unlimited.
 */
export function cloudReady(): boolean {
  if (!providerConfigured()) return false;
  if (isProduction() && !redisConfigured() && !rateLimitDisabled()) return false;
  return true;
}

/** Local mock provider is active only in development when no provider is set. */
export function mockActive(): boolean {
  return !providerConfigured() && !isProduction();
}
