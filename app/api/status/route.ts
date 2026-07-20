import { NextRequest, NextResponse } from "next/server";
import {
  GENERATION_LIMIT,
  cloudReady,
  mockActive,
  rateLimitDisabled,
  redisConfigured,
} from "@/lib/server/config";
import { getClientIp } from "@/lib/server/http";
import { peekQuota } from "@/lib/server/ratelimit";
import type { StatusResponse } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  let remaining: number | null = null;
  if (redisConfigured() && !rateLimitDisabled()) {
    try {
      remaining = await peekQuota(getClientIp(req.headers));
    } catch {
      remaining = null;
    }
  }

  const response: StatusResponse = {
    configured: cloudReady(),
    mock: mockActive(),
    remaining,
    limit: GENERATION_LIMIT,
  };
  return NextResponse.json(response);
}
