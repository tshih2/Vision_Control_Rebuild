#!/usr/bin/env node
/**
 * Replicate smoke test — verify a model version accepts our skeleton PNG
 * before pinning it in REPLICATE_MODEL_VERSION.
 *
 * Usage (from the project root, Node 18+):
 *   node scripts/smoke-test.mjs --inspect <owner/name>
 *       Free: resolve the latest version and print its input fields, then exit.
 *
 *   node scripts/smoke-test.mjs <model-or-version> <skeleton.png> "<prompt>"
 *       Paid: create a real prediction with prompt + skeleton image and poll it.
 *
 * Environment (read from .env.local in the project root, or the shell):
 *   REPLICATE_API_TOKEN        required
 *   REPLICATE_INPUT_IMAGE_KEY  optional, name of the image input field
 *                              (default "image"; e.g. "control_image")
 *   REPLICATE_EXTRA_INPUT      optional JSON merged into the model input,
 *                              e.g. {"control_mode":4,"guidance_scale":3.5}
 */

import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const API = "https://api.replicate.com/v1";

// ── minimal .env.local loader ────────────────────────────────────────────────
// Matches standard dotenv semantics: within the file, later duplicate keys
// win (last line assigned takes effect); real shell/CI environment variables
// set *before* this script runs always take precedence over the file.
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

async function api(path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${process.env.REPLICATE_API_TOKEN}`,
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
    die(`Replicate API ${res.status} on ${path}:\n${text.slice(0, 800)}`);
  }
  return json;
}

function describeInputSchema(version) {
  const schemas = version?.openapi_schema?.components?.schemas ?? {};
  const input = schemas.Input;
  const props = input?.properties;
  if (!props) {
    console.log("  (input schema not available)");
    return;
  }
  const required = new Set(input.required ?? []);
  console.log("  input fields:");
  for (const [name, rawSpec] of Object.entries(props)) {
    let spec = rawSpec ?? {};
    let enumValues = spec.enum;
    // Enums are usually behind an allOf → $ref to another schema.
    const ref = spec.allOf?.[0]?.$ref ?? spec.$ref;
    if (ref) {
      const refName = ref.split("/").pop();
      const refSchema = refName ? schemas[refName] : undefined;
      if (refSchema) {
        enumValues = enumValues ?? refSchema.enum;
        spec = { ...refSchema, ...spec };
      }
    }
    const type = spec.type ?? (enumValues ? "enum" : "unknown");
    const parts = [`    - ${name}: ${type}`];
    if (required.has(name)) parts.push("(required)");
    if (spec.default !== undefined) parts.push(`default=${JSON.stringify(spec.default)}`);
    if (enumValues) parts.push(`options=${JSON.stringify(enumValues)}`);
    let line = parts.join(" ");
    if (typeof spec.description === "string" && spec.description) {
      line += ` — ${spec.description.slice(0, 90)}`;
    }
    console.log(line);
  }
}

function parseExtraInput() {
  const raw = process.env.REPLICATE_EXTRA_INPUT;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch {
    die("REPLICATE_EXTRA_INPUT is not valid JSON.");
  }
  return {};
}

// ── main ─────────────────────────────────────────────────────────────────────
loadEnvLocal();

const rawArgs = process.argv.slice(2);
const inspectOnly = rawArgs.includes("--inspect");
const args = rawArgs.filter((a) => a !== "--inspect");

if (!process.env.REPLICATE_API_TOKEN) {
  die("REPLICATE_API_TOKEN is not set (put it in .env.local or the environment).");
}

// ── inspect mode (free) ──────────────────────────────────────────────────────
if (inspectOnly) {
  const slug = args[0];
  if (!slug || !slug.includes("/")) {
    console.log("Usage: node scripts/smoke-test.mjs --inspect <owner/name>");
    process.exit(1);
  }
  console.log(`→ Inspecting ${slug} … (no prediction created, no cost)`);
  const model = await api(`/models/${slug}`);
  const version = model?.latest_version;
  if (!version?.id) die("Could not resolve the model's latest version id.");
  console.log(`  latest version: ${version.id}`);
  describeInputSchema(version);
  console.log(
    "\nIf the conditioning-image field is not called \"image\", set REPLICATE_INPUT_IMAGE_KEY."
  );
  console.log(
    'Model-specific settings (e.g. a pose control mode) go into REPLICATE_EXTRA_INPUT as JSON.'
  );
  process.exit(0);
}

// ── smoke test mode (creates a real, billed prediction) ──────────────────────
const [modelOrVersion, imagePath, ...promptParts] = args;
const prompt = promptParts.join(" ");

if (!modelOrVersion || !imagePath || !prompt) {
  console.log(
    'Usage: node scripts/smoke-test.mjs <model-or-version> <skeleton.png> "<prompt>"\n' +
      "       node scripts/smoke-test.mjs --inspect <owner/name>"
  );
  process.exit(1);
}
if (!existsSync(imagePath)) {
  die(`Image file not found: ${imagePath}`);
}

let version = modelOrVersion;

if (modelOrVersion.includes("/")) {
  console.log(`→ Resolving latest version of ${modelOrVersion} …`);
  const model = await api(`/models/${modelOrVersion}`);
  version = model?.latest_version?.id;
  if (!version) die("Could not resolve the model's latest version id.");
  console.log(`  latest version: ${version}`);
  describeInputSchema(model.latest_version);
  console.log("");
}

const imageKey = process.env.REPLICATE_INPUT_IMAGE_KEY || "image";
const extraInput = parseExtraInput();
// Sniff the real format from magic bytes — the app exports JPEG skeletons
// (3-channel by construction), but PNG files should also keep working.
const imageBytes = readFileSync(imagePath);
const imageMime =
  imageBytes[0] === 0xff && imageBytes[1] === 0xd8 ? "image/jpeg" : "image/png";
const dataUrl = `data:${imageMime};base64,${imageBytes.toString("base64")}`;

const input = { ...extraInput, prompt, [imageKey]: dataUrl };
const shownInput = { ...input, [imageKey]: "<skeleton png data url>" };
console.log(`→ Creating prediction with input: ${JSON.stringify(shownInput)}`);

const created = await api("/predictions", {
  method: "POST",
  body: JSON.stringify({ version, input }),
});
console.log(`  prediction id: ${created.id}`);

const started = Date.now();
let prediction = created;
while (["starting", "processing"].includes(prediction.status)) {
  if (Date.now() - started > 5 * 60 * 1000) die("Timed out after 5 minutes.");
  await new Promise((r) => setTimeout(r, 3000));
  prediction = await api(`/predictions/${created.id}`);
  process.stdout.write(`  status: ${prediction.status}      \r`);
}
console.log(`\n  final status: ${prediction.status}`);

if (prediction.status !== "succeeded") {
  die(`Prediction did not succeed:\n${JSON.stringify(prediction.error, null, 2)}`);
}

const out = prediction.output;
const url = typeof out === "string" ? out : Array.isArray(out) ? out[out.length - 1] : null;
console.log(`\n✔ SUCCESS — output image:\n  ${url}\n`);
console.log("Open the image and check the figure actually follows your captured pose.");
console.log("If it does, pin this version in .env.local / Vercel:");
console.log(`  REPLICATE_MODEL_VERSION=${version}`);
if (imageKey !== "image") {
  console.log(`  REPLICATE_INPUT_IMAGE_KEY=${imageKey}`);
}
if (Object.keys(extraInput).length > 0) {
  console.log(`  REPLICATE_EXTRA_INPUT=${JSON.stringify(extraInput)}`);
}
