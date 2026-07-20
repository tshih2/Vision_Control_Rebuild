import "server-only";

import type { GenerationStatus } from "@/lib/types";

export interface ProviderPrediction {
  status: GenerationStatus;
  imageUrl?: string;
}

export interface GenerationOptions {
  /** Validated id from the checkpoint registry (lib/models.ts). */
  checkpointId?: string;
  /** Validated id from the LoRA registry (lib/models.ts). */
  loraId?: string;
  /** Validated id from the aspect-ratio registry (lib/models.ts). */
  aspectRatioId?: string;
}

/**
 * Provider adapter boundary. Everything provider-specific stays behind this
 * interface and inside `lib/server/` — no provider detail may reach the client.
 */
export interface GenerationProvider {
  create(
    prompt: string,
    controlImageDataUrl: string,
    options?: GenerationOptions
  ): Promise<{ id: string }>;
  get(id: string): Promise<ProviderPrediction>;
}

/**
 * Thrown when the upstream provider fails. The message is intentionally
 * generic and safe to show to users; details are logged server-side only.
 */
export class ProviderError extends Error {
  constructor(message = "The generation service failed. Please try again.") {
    super(message);
    this.name = "ProviderError";
  }
}
