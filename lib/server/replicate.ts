import "server-only";

import type { GenerationStatus } from "@/lib/types";
import { ProviderError, type GenerationProvider, type ProviderPrediction } from "./provider";

const API_BASE = "https://api.replicate.com/v1";

interface ReplicatePredictionPayload {
  id?: string;
  status?: string;
  output?: unknown;
  error?: unknown;
}

function authHeaders(): Record<string, string> {
  const token = process.env.REPLICATE_API_TOKEN;
  if (!token) throw new ProviderError();
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
}

function parseExtraInput(): Record<string, unknown> {
  const raw = process.env.REPLICATE_EXTRA_INPUT;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    console.error("[replicate] REPLICATE_EXTRA_INPUT is not valid JSON; ignoring it");
  }
  return {};
}

function mapStatus(payload: ReplicatePredictionPayload): ProviderPrediction {
  const status = payload.status ?? "starting";

  if (status === "succeeded") {
    let imageUrl: string | undefined;
    const out = payload.output;
    if (typeof out === "string") {
      imageUrl = out;
    } else if (Array.isArray(out)) {
      const last = out[out.length - 1];
      if (typeof last === "string") imageUrl = last;
    }
    if (imageUrl) return { status: "succeeded", imageUrl };
    console.error("[replicate] prediction succeeded but returned no image URL");
    return { status: "failed" };
  }

  if (status === "failed" || status === "canceled") {
    // Log details server-side only; never forward provider error text.
    console.error("[replicate] prediction failed:", payload.error);
    return { status: "failed" };
  }

  const mapped: GenerationStatus = status === "processing" ? "processing" : "pending";
  return { status: mapped };
}

export const replicateProvider: GenerationProvider = {
  async create(prompt, controlImageDataUrl) {
    const version = process.env.REPLICATE_MODEL_VERSION;
    if (!version) throw new ProviderError();

    const imageKey = process.env.REPLICATE_INPUT_IMAGE_KEY || "image";
    const input: Record<string, unknown> = {
      ...parseExtraInput(),
      prompt,
      [imageKey]: controlImageDataUrl,
    };

    let res: Response;
    try {
      res = await fetch(`${API_BASE}/predictions`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ version, input }),
        cache: "no-store",
      });
    } catch (err) {
      console.error("[replicate] create request failed:", err);
      throw new ProviderError();
    }

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.error(`[replicate] create returned ${res.status}:`, body.slice(0, 500));
      throw new ProviderError();
    }

    const data = (await res.json()) as ReplicatePredictionPayload;
    if (!data.id) {
      console.error("[replicate] create response missing prediction id");
      throw new ProviderError();
    }
    return { id: data.id };
  },

  async get(id) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) {
      throw new ProviderError();
    }

    let res: Response;
    try {
      res = await fetch(`${API_BASE}/predictions/${id}`, {
        headers: authHeaders(),
        cache: "no-store",
      });
    } catch (err) {
      console.error("[replicate] get request failed:", err);
      throw new ProviderError();
    }

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.error(`[replicate] get returned ${res.status}:`, body.slice(0, 500));
      throw new ProviderError();
    }

    const data = (await res.json()) as ReplicatePredictionPayload;
    return mapStatus(data);
  },
};
