import { NextRequest, NextResponse } from "next/server";
import { falConfigured, mockActive, replicateConfigured } from "@/lib/server/config";
import { FAL_ID_PREFIX, falProvider } from "@/lib/server/fal";
import { apiError } from "@/lib/server/http";
import { MOCK_ID_PREFIX, mockProvider } from "@/lib/server/mock";
import { ProviderError } from "@/lib/server/provider";
import { replicateProvider } from "@/lib/server/replicate";
import type { GenerationStateResponse } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  if (!id || id.length > 128) {
    return apiError(400, "invalid_request", "Invalid generation id.");
  }

  try {
    if (id.startsWith(MOCK_ID_PREFIX)) {
      if (!mockActive()) {
        return apiError(404, "not_found", "Unknown generation.");
      }
      const state = await mockProvider.get(id);
      const response: GenerationStateResponse = {
        status: state.status,
        imageUrl: state.imageUrl,
      };
      return NextResponse.json(response);
    }

    if (id.startsWith(FAL_ID_PREFIX)) {
      if (!falConfigured()) {
        return apiError(
          503,
          "not_configured",
          "Cloud generation is not configured on this deployment yet."
        );
      }
      const state = await falProvider.get(id.slice(FAL_ID_PREFIX.length));
      const response: GenerationStateResponse = {
        status: state.status,
        imageUrl: state.imageUrl,
      };
      return NextResponse.json(response);
    }

    if (!replicateConfigured()) {
      return apiError(
        503,
        "not_configured",
        "Cloud generation is not configured on this deployment yet."
      );
    }

    const state = await replicateProvider.get(id);
    const response: GenerationStateResponse = {
      status: state.status,
      imageUrl: state.imageUrl,
    };
    return NextResponse.json(response);
  } catch (err) {
    if (!(err instanceof ProviderError)) {
      console.error("[generate/:id] unexpected error:", err);
    }
    return apiError(
      502,
      "provider_error",
      "Could not check the generation status. Please try again."
    );
  }
}
