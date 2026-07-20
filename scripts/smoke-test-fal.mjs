#!/usr/bin/env node
/**
 * fal.ai smoke test — verify the SDXL ControlNet Union endpoint follows our
 * OpenPose-format skeleton before wiring it into the deployed app.
 *
 * Usage (from the project root, Node 18+):
 *   node scripts/smoke-test-fal.mjs <skeleton.jpg> "<prompt>" [checkpoint] [lora]
 *
 *   [checkpoint]  optional HF repo id (default stabilityai/stable-diffusion-xl-base-1.0)
 *   [lora]        optional HF repo id of an SDXL LoRA (default: none)
 *
 * Environment (read from .env.local in the project root, or the shell):
 *   FAL_KEY               required (https://fal.ai/dashboard/keys)
 *   FAL_CONTROLNET_PATH   optional (default xinsir/controlnet-openpose-sdxl-1.0)
 *   FAL_CONTROLNET_SCALE  optional (default 0.9)
 *   FAL_EXTRA_INPUT       optional JSON merged into the input
 *
 * The skeleton is uploaded to fal's CDN first (fal's controlnet image
 * loader is unreliable with large inline base64 data URIs — confirmed via
 * fal's own docs and reproduced live), then the resulting URL goes into
 * `controlnets[0].image_url`.
 */

import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const QUEUE_BASE = "https://queue.fal.run";
const REST_BASE = "https://rest.fal.ai";
// Matches lib/server/fal.ts: the fal-ai/lora endpoint supports custom
// checkpoints, LoRAs, and raw (unpreprocessed) controlnet images.
const ENDPOINT = "fal-ai/lora";
const DEFAULT_CHECKPOINT = "stabilityai/stable-diffusion-xl-base-1.0";
const DEFAULT_CONTROLNET = "xinsir/controlnet-openpose-sdxl-1.0";

function loadEnvLocal() {
  const path = resolve(process.cwd(), ".env.local");
  if (!existsSync(path)) return;
  const preExisting = new Set(Object.keys(process.env));
  const fromFile = new Map();
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const [, key, rawValue] = m;
    fromFile.set(key, rawValue.replace(/^["']|["']$/g, ""));
  }
  for (const [key, value] of fromFile) {
    if (preExisting.has(key)) continue;
    process.env[key] = value;
  }
}

function die(message) {
  console.error(`\n✖ ${message}`);
  process.exit(1);
}

async function falApi(url, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Key ${process.env.FAL_KEY}`,
      "Content-Type": "application/json",
      ...init.headers,
    },
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* keep raw text for the error below */
  }
  if (!res.ok) {
    die(`fal API ${res.status} on ${url}:\n${text.slice(0, 800)}`);
  }
  return json;
}

function parseExtraInput() {
  const raw = process.env.FAL_EXTRA_INPUT;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch {
    die("FAL_EXTRA_INPUT is not valid JSON.");
  }
  return {};
}

// ── main ─────────────────────────────────────────────────────────────────────
loadEnvLocal();

const [imagePath, promptArg, checkpointArg, loraArg] = process.argv.slice(2);
const prompt = promptArg ?? "";

if (!imagePath || !prompt) {
  console.log(
    'Usage: node scripts/smoke-test-fal.mjs <skeleton.jpg> "<prompt>" [checkpoint] [lora]'
  );
  process.exit(1);
}
if (!process.env.FAL_KEY) {
  die("FAL_KEY is not set (get one at https://fal.ai/dashboard/keys, put it in .env.local).");
}
if (!existsSync(imagePath)) {
  die(`Image file not found: ${imagePath}`);
}

const imageBytes = readFileSync(imagePath);
const imageMime =
  imageBytes[0] === 0xff && imageBytes[1] === 0xd8 ? "image/jpeg" : "image/png";

console.log(`→ Uploading control image to fal CDN (${imageBytes.length} bytes)…`);
const initiated = await falApi(
  `${REST_BASE}/storage/upload/initiate?storage_type=fal-cdn-v3`,
  {
    method: "POST",
    body: JSON.stringify({
      content_type: imageMime,
      file_name: `control.${imageMime === "image/png" ? "png" : "jpg"}`,
    }),
  }
);
if (!initiated?.upload_url || !initiated?.file_url) {
  die(`Upload initiate response missing upload_url/file_url: ${JSON.stringify(initiated)}`);
}
const putRes = await fetch(initiated.upload_url, {
  method: "PUT",
  headers: { "Content-Type": imageMime },
  body: imageBytes,
});
if (!putRes.ok) {
  die(`Upload PUT failed with ${putRes.status}: ${await putRes.text().catch(() => "")}`);
}
const controlImageUrl = initiated.file_url;
console.log(`  uploaded: ${controlImageUrl}`);

const scaleRaw = Number(process.env.FAL_CONTROLNET_SCALE);
const input = {
  ...parseExtraInput(),
  model_name: checkpointArg || DEFAULT_CHECKPOINT,
  prompt,
  image_size: "square_hd",
  loras: loraArg ? [{ path: loraArg, scale: 1 }] : [],
  controlnets: [
    {
      path: process.env.FAL_CONTROLNET_PATH || DEFAULT_CONTROLNET,
      image_url: controlImageUrl,
      conditioning_scale: Number.isFinite(scaleRaw) && scaleRaw > 0 ? scaleRaw : 0.9,
    },
  ],
};
console.log(`→ Submitting to ${ENDPOINT} with input: ${JSON.stringify(input)}`);

const submitted = await falApi(`${QUEUE_BASE}/${ENDPOINT}`, {
  method: "POST",
  body: JSON.stringify(input),
});
if (!submitted?.request_id) die("Submit response missing request_id.");
console.log(`  request id: ${submitted.request_id}`);

const statusUrl = `${QUEUE_BASE}/${ENDPOINT}/requests/${submitted.request_id}/status`;
const resultUrl = `${QUEUE_BASE}/${ENDPOINT}/requests/${submitted.request_id}`;

console.log(
  "  note: the FIRST run of a checkpoint/LoRA can take minutes (weights cold-load)."
);
const started = Date.now();
let status = "IN_QUEUE";
while (status === "IN_QUEUE" || status === "IN_PROGRESS") {
  if (Date.now() - started > 8 * 60 * 1000) die("Timed out after 8 minutes.");
  await new Promise((r) => setTimeout(r, 2000));
  const s = await falApi(statusUrl);
  status = s?.status ?? "IN_QUEUE";
  process.stdout.write(`  status: ${status}          \r`);
}
console.log(`\n  final status: ${status}`);

const result = await falApi(resultUrl);
if (result?.error) {
  die(`Generation failed:\n${JSON.stringify(result.error, null, 2)}`);
}
const url = result?.images?.[0]?.url;
if (!url) die(`Completed but no image URL. Full response:\n${JSON.stringify(result).slice(0, 800)}`);

console.log(`\n✔ SUCCESS — output image:\n  ${url}\n`);
console.log("Open the image and check the figure actually follows your captured pose.");
console.log("If it does, the app will use fal automatically once FAL_KEY is set.");
