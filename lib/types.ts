/** Shared request/response types between the client and the API routes. */

export type GenerationStatus = "pending" | "processing" | "succeeded" | "failed";

export type ApiErrorCode =
  | "invalid_request"
  | "rate_limited"
  | "not_configured"
  | "provider_error"
  | "not_found";

export interface CreateGenerationRequest {
  prompt: string;
  /** Skeleton control image as a data:image (png/jpeg) base64 URL (512×512). */
  controlImage: string;
  /** Id from the curated checkpoint registry (lib/models.ts). */
  checkpointId?: string;
  /** Id from the curated LoRA registry (lib/models.ts). */
  loraId?: string;
  /** Id from the curated aspect-ratio registry (lib/models.ts). */
  aspectRatioId?: string;
}

export interface CreateGenerationResponse {
  id: string;
  /** Remaining anonymous quota after this request; null when unlimited (mock/dev). */
  remaining: number | null;
}

export interface GenerationStateResponse {
  status: GenerationStatus;
  imageUrl?: string;
}

export interface StatusResponse {
  /** True when cloud generation is fully configured on the server. */
  configured: boolean;
  /** True when the server is running the local mock provider (dev only). */
  mock: boolean;
  /** Remaining anonymous quota for this IP; null when unknown/unlimited. */
  remaining: number | null;
  limit: number;
}

export interface ApiErrorBody {
  error: { code: ApiErrorCode; message: string };
}

export const PROMPT_MAX_LENGTH = 500;
