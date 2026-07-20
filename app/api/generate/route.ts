import { NextRequest, NextResponse } from "next/server";
import {
  activeProvider,
  cloudReady,
  isProduction,
  mockActive,
  providerConfigured,
  rateLimitDisabled,
  redisConfigured,
} from "@/lib/server/config";
import { findAspectRatio, findCheckpoint, findLora } from "@/lib/models";
import { FAL_ID_PREFIX, falProvider } from "@/lib/server/fal";
import { apiError, getClientIp } from "@/lib/server/http";
import { mockProvider } from "@/lib/server/mock";
import { ProviderError } from "@/lib/server/provider";
import { replicateProvider } from "@/lib/server/replicate";
import { consumeQuota } from "@/lib/server/ratelimit";
import { PROMPT_MAX_LENGTH, type CreateGenerationResponse } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Skeleton PNGs are small; anything bigger than ~2.5 MB is not ours.
const MAX_CONTROL_IMAGE_CHARS = 2_500_000;

export async function POST(req: NextRequest) {
  // ── parse + validate ───────────────────────────────────────────────────────
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError(400, "invalid_request", "Request body must be JSON.");
  }

  const { prompt, controlImage, checkpointId, loraId, aspectRatioId } = (body ??
    {}) as {
    prompt?: unknown;
    controlImage?: unknown;
    checkpointId?: unknown;
    loraId?: unknown;
    aspectRatioId?: unknown;
  };

  if (typeof prompt !== "string" || prompt.trim().length === 0) {
    return apiError(400, "invalid_request", "Please enter a prompt.");
  }
  if (prompt.length > PROMPT_MAX_LENGTH) {
    return apiError(
      400,
      "invalid_request",
      `Prompt is too long (max ${PROMPT_MAX_LENGTH} characters).`
    );
  }
  if (
    typeof controlImage !== "string" ||
    !(
      controlImage.startsWith("data:image/png;base64,") ||
      controlImage.startsWith("data:image/jpeg;base64,")
    )
  ) {
    return apiError(
      400,
      "invalid_request",
      "A captured pose is required before generating."
    );
  }
  if (controlImage.length > MAX_CONTROL_IMAGE_CHARS) {
    return apiError(400, "invalid_request", "Control image is too large.");
  }

  // Model selection: only ids from the curated registry are accepted.
  if (checkpointId !== undefined && typeof checkpointId !== "string") {
    return apiError(400, "invalid_request", "Invalid model selection.");
  }
  if (loraId !== undefined && typeof loraId !== "string") {
    return apiError(400, "invalid_request", "Invalid style selection.");
  }
  if (aspectRatioId !== undefined && typeof aspectRatioId !== "string") {
    return apiError(400, "invalid_request", "Invalid aspect ratio selection.");
  }
  if (findCheckpoint(checkpointId) === null) {
    return apiError(400, "invalid_request", "Unknown model selection.");
  }
  if (findLora(loraId) === null) {
    return apiError(400, "invalid_request", "Unknown style selection.");
  }
  if (findAspectRatio(aspectRatioId) === null) {
    return apiError(400, "invalid_request", "Unknown aspect ratio selection.");
  }

  // ── mode selection ─────────────────────────────────────────────────────────
  if (!providerConfigured()) {
    if (mockActive()) {
      const { id } = await mockProvider.create(prompt.trim(), controlImage);
      const response: CreateGenerationResponse = { id, remaining: null };
      return NextResponse.json(response);
    }
    return apiError(
      503,
      "not_configured",
      "Cloud generation is not configured on this deployment yet."
    );
  }

  // Production must never run without the rate limiter — refuse instead of
  // silently allowing unlimited anonymous generation. DISABLE_RATE_LIMIT=1
  // is the explicit, documented override for pre-launch testing.
  if (isProduction() && !redisConfigured() && !rateLimitDisabled()) {
    console.error(
      "[generate] refusing request: Upstash Redis is not configured in production"
    );
    return apiError(
      503,
      "not_configured",
      "Generation is temporarily unavailable on this deployment."
    );
  }

  if (!cloudReady()) {
    return apiError(
      503,
      "not_configured",
      "Cloud generation is not configured on this deployment yet."
    );
  }

  // ── rate limit ─────────────────────────────────────────────────────────────
  let remaining: number | null = null;
  if (rateLimitDisabled()) {
    if (isProduction()) {
      console.warn(
        "[generate] DISABLE_RATE_LIMIT=1 in production — anonymous generation is UNMETERED"
      );
    }
  } else {
    try {
      const quota = await consumeQuota(getClientIp(req.headers));
      remaining = quota.remaining;
      if (!quota.allowed) {
        return apiError(
          429,
          "rate_limited",
          "Daily free limit reached — anonymous use is capped at 3 generations per 24 hours."
        );
      }
    } catch (err) {
      // Fail closed: if the limiter is down we do not generate.
      console.error("[generate] rate limiter unavailable:", err);
      return apiError(
        503,
        "provider_error",
        "Generation is temporarily unavailable. Please try again later."
      );
    }
  }

  // ── create prediction ──────────────────────────────────────────────────────
  const provider = activeProvider();
  if (!provider) {
    return apiError(
      503,
      "not_configured",
      "Cloud generation is not configured on this deployment yet."
    );
  }
  try {
    let id: string;
    const genOptions = { checkpointId, loraId, aspectRatioId };
    if (provider === "fal") {
      const created = await falProvider.create(
        prompt.trim(),
        controlImage,
        genOptions
      );
      id = `${FAL_ID_PREFIX}${created.id}`;
    } else {
      const created = await replicateProvider.create(prompt.trim(), controlImage);
      id = created.id;
    }
    const response: CreateGenerationResponse = { id, remaining };
    return NextResponse.json(response);
  } catch (err) {
    if (!(err instanceof ProviderError)) {
      console.error("[generate] unexpected error:", err);
    }
    return apiError(
      502,
      "provider_error",
      "The generation service failed to start. Please try again."
    );
  }
}
