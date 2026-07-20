import "server-only";

import { findAspectRatio, findCheckpoint, findLora } from "@/lib/models";
import {
  ProviderError,
  type GenerationOptions,
  type GenerationProvider,
  type ProviderPrediction,
} from "./provider";

/**
 * fal.ai provider — SDXL with user-selected checkpoint + LoRA and a raw
 * OpenPose ControlNet, via fal's `fal-ai/lora` endpoint and queue API.
 *
 * Why this endpoint: it takes `model_name` (any HF SDXL checkpoint), a
 * `loras` array, and `controlnets` whose `image_url` is consumed **as-is**
 * (no preprocessing) — so our OpenPose-format skeleton drives the pose via
 * xinsir's openpose SDXL ControlNet, the community-standard strong one.
 * Every practical Replicate pose model either re-detects poses from photos
 * or (FLUX Union Pro) follows the skeleton too weakly.
 */

const QUEUE_BASE = "https://queue.fal.run";
const REST_BASE = "https://rest.fal.ai";
/** Endpoint is fixed: the input shape below is specific to fal-ai/lora. */
const ENDPOINT = "fal-ai/lora";
const DEFAULT_CONTROLNET = "xinsir/controlnet-openpose-sdxl-1.0";
const DEFAULT_CONTROLNET_SCALE = 0.9;

/** Generation ids from this provider are namespaced with this prefix. */
export const FAL_ID_PREFIX = "fal_";

function authHeaders(): Record<string, string> {
  const key = process.env.FAL_KEY;
  if (!key) throw new ProviderError();
  return {
    Authorization: `Key ${key}`,
    "Content-Type": "application/json",
  };
}

function parseExtraInput(): Record<string, unknown> {
  const raw = process.env.FAL_EXTRA_INPUT;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    console.error("[fal] FAL_EXTRA_INPUT is not valid JSON; ignoring it");
  }
  return {};
}

function controlnetScale(): number {
  const raw = Number(process.env.FAL_CONTROLNET_SCALE);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_CONTROLNET_SCALE;
}

/**
 * fal's own docs say inline base64 `image_url` is "not recommended for
 * files larger than a few KB" — our 512x512 pose JPEG is well past that,
 * and it showed up as an intermittent "Could not load image from url" 422
 * on the controlnet image. Upload the control image first (fal's real
 * upload flow, verified against fal-js's storage.ts source and smoke-tested
 * against a live key) and pass the resulting CDN URL instead.
 */
async function uploadControlImage(dataUrl: string): Promise<string> {
  const match = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
  if (!match) {
    console.error("[fal] control image is not a base64 data URL");
    throw new ProviderError();
  }
  const [, mime, base64] = match;
  const bytes = Buffer.from(base64, "base64");
  const fileName = `control.${mime === "image/png" ? "png" : "jpg"}`;

  let initiateRes: Response;
  try {
    initiateRes = await fetch(
      `${REST_BASE}/storage/upload/initiate?storage_type=fal-cdn-v3`,
      {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ content_type: mime, file_name: fileName }),
        cache: "no-store",
      }
    );
  } catch (err) {
    console.error("[fal] upload initiate failed:", err);
    throw new ProviderError();
  }
  if (!initiateRes.ok) {
    const body = await initiateRes.text().catch(() => "");
    console.error(`[fal] upload initiate returned ${initiateRes.status}:`, body.slice(0, 500));
    throw new ProviderError();
  }

  const initiateData = (await initiateRes.json()) as {
    upload_url?: string;
    file_url?: string;
  };
  if (!initiateData.upload_url || !initiateData.file_url) {
    console.error("[fal] upload initiate response missing upload_url/file_url");
    throw new ProviderError();
  }

  let putRes: Response;
  try {
    putRes = await fetch(initiateData.upload_url, {
      method: "PUT",
      headers: { "Content-Type": mime },
      body: bytes,
      cache: "no-store",
    });
  } catch (err) {
    console.error("[fal] upload PUT failed:", err);
    throw new ProviderError();
  }
  if (!putRes.ok) {
    const body = await putRes.text().catch(() => "");
    console.error(`[fal] upload PUT returned ${putRes.status}:`, body.slice(0, 500));
    throw new ProviderError();
  }

  return initiateData.file_url;
}

interface FalQueueSubmitPayload {
  request_id?: string;
}

interface FalQueueStatusPayload {
  status?: string;
}

interface FalResultPayload {
  images?: Array<{ url?: string }>;
  error?: unknown;
}

export const falProvider: GenerationProvider = {
  async create(prompt, controlImageDataUrl, options?: GenerationOptions) {
    const checkpoint = findCheckpoint(options?.checkpointId);
    const lora = findLora(options?.loraId);
    const aspectRatio = findAspectRatio(options?.aspectRatioId);
    if (!checkpoint || !lora || !aspectRatio) {
      // Route validates ids first; reaching here is a programming error.
      console.error("[fal] unknown checkpoint/lora/aspect-ratio id:", options);
      throw new ProviderError();
    }

    // LoRAs only activate when their trigger phrase is present.
    const finalPrompt = lora.triggerPhrase
      ? `${prompt}, ${lora.triggerPhrase}`
      : prompt;

    // fal's controlnet image loader is unreliable with large inline base64
    // data URIs (documented + reproduced) — upload first, pass a real URL.
    const controlImageUrl = await uploadControlImage(controlImageDataUrl);

    const input: Record<string, unknown> = {
      ...parseExtraInput(),
      model_name: checkpoint.modelName,
      prompt: finalPrompt,
      image_size: aspectRatio.falSize,
      loras: lora.path ? [{ path: lora.path, scale: lora.scale }] : [],
      controlnets: [
        {
          path: process.env.FAL_CONTROLNET_PATH || DEFAULT_CONTROLNET,
          image_url: controlImageUrl,
          conditioning_scale: controlnetScale(),
        },
      ],
    };

    let res: Response;
    try {
      res = await fetch(`${QUEUE_BASE}/${ENDPOINT}`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify(input),
        cache: "no-store",
      });
    } catch (err) {
      console.error("[fal] submit request failed:", err);
      throw new ProviderError();
    }

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.error(`[fal] submit returned ${res.status}:`, body.slice(0, 500));
      throw new ProviderError();
    }

    const data = (await res.json()) as FalQueueSubmitPayload;
    if (!data.request_id) {
      console.error("[fal] submit response missing request_id");
      throw new ProviderError();
    }
    return { id: data.request_id };
  },

  async get(id): Promise<ProviderPrediction> {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) {
      throw new ProviderError();
    }
    const base = `${QUEUE_BASE}/${ENDPOINT}/requests/${id}`;

    let statusRes: Response;
    try {
      statusRes = await fetch(`${base}/status`, {
        headers: authHeaders(),
        cache: "no-store",
      });
    } catch (err) {
      console.error("[fal] status request failed:", err);
      throw new ProviderError();
    }

    if (!statusRes.ok) {
      const body = await statusRes.text().catch(() => "");
      console.error(`[fal] status returned ${statusRes.status}:`, body.slice(0, 300));
      throw new ProviderError();
    }

    const statusData = (await statusRes.json()) as FalQueueStatusPayload;
    if (statusData.status === "IN_QUEUE") return { status: "pending" };
    if (statusData.status === "IN_PROGRESS") return { status: "processing" };
    if (statusData.status !== "COMPLETED") {
      console.error("[fal] unexpected status:", statusData.status);
      return { status: "pending" };
    }

    // COMPLETED — fetch the result (which may still describe a failure).
    let resultRes: Response;
    try {
      resultRes = await fetch(base, { headers: authHeaders(), cache: "no-store" });
    } catch (err) {
      console.error("[fal] result request failed:", err);
      throw new ProviderError();
    }

    if (!resultRes.ok) {
      const body = await resultRes.text().catch(() => "");
      console.error(`[fal] result returned ${resultRes.status}:`, body.slice(0, 500));
      return { status: "failed" };
    }

    const result = (await resultRes.json()) as FalResultPayload;
    if (result.error) {
      console.error("[fal] generation failed:", result.error);
      return { status: "failed" };
    }
    const imageUrl = result.images?.[0]?.url;
    if (typeof imageUrl === "string" && imageUrl.length > 0) {
      return { status: "succeeded", imageUrl };
    }
    console.error("[fal] completed result had no image URL");
    return { status: "failed" };
  },
};
