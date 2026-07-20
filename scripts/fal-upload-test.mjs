#!/usr/bin/env node
/**
 * One-off diagnostic — NOT wired into the app yet.
 *
 * The previous version of this script hit the wrong endpoint
 * (api.fal.ai/v1/serverless/files/...) and got a 403 "This API key is not
 * permitted to perform this action" — that's a different fal product
 * surface (persistent dataset storage) that a normal FAL_KEY isn't scoped
 * for.
 *
 * This version replicates fal's own JS client SDK's real upload flow
 * (read straight from its source, libs/client/src/storage.ts):
 *   1. POST rest.fal.ai/storage/upload/initiate  -> { upload_url, file_url }
 *   2. PUT the raw file bytes to upload_url
 *   3. file_url from step 1 is the public URL to use as image_url
 *
 * Usage:
 *   node scripts/fal-upload-test.mjs <skeleton.jpg>
 */

import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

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

loadEnvLocal();

const [imagePath] = process.argv.slice(2);
if (!imagePath) {
  console.log("Usage: node scripts/fal-upload-test.mjs <skeleton.jpg>");
  process.exit(1);
}
if (!process.env.FAL_KEY) die("FAL_KEY is not set (.env.local).");
if (!existsSync(imagePath)) die(`Image file not found: ${imagePath}`);

const bytes = readFileSync(imagePath);
const mime = bytes[0] === 0xff && bytes[1] === 0xd8 ? "image/jpeg" : "image/png";
const fileName = imagePath.split(/[\\/]/).pop();

const authHeaders = { Authorization: `Key ${process.env.FAL_KEY}` };

// ── step 1: initiate ─────────────────────────────────────────────────────
const initiateUrl = "https://rest.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3";
console.log(`→ POST ${initiateUrl}`);
console.log(`  body: {"content_type":"${mime}","file_name":"${fileName}"}`);

const initiateRes = await fetch(initiateUrl, {
  method: "POST",
  headers: { ...authHeaders, "Content-Type": "application/json" },
  body: JSON.stringify({ content_type: mime, file_name: fileName }),
});
const initiateText = await initiateRes.text();
console.log(`\n← HTTP ${initiateRes.status}`);
console.log(initiateText);

if (!initiateRes.ok) {
  die("Initiate step failed — paste this whole output back.");
}

let initiateJson;
try {
  initiateJson = JSON.parse(initiateText);
} catch {
  die("Initiate response was not JSON — paste this whole output back.");
}

const uploadUrl = initiateJson.upload_url;
const fileUrl = initiateJson.file_url;
if (!uploadUrl || !fileUrl) {
  die(
    `Response is missing upload_url or file_url — got keys: ${Object.keys(initiateJson).join(", ")}. Paste this whole output back.`
  );
}

// ── step 2: upload the actual bytes ─────────────────────────────────────
console.log(`\n→ PUT ${uploadUrl}`);
const putRes = await fetch(uploadUrl, {
  method: "PUT",
  headers: { "Content-Type": mime },
  body: bytes,
});
console.log(`← HTTP ${putRes.status}`);
if (!putRes.ok) {
  const putText = await putRes.text().catch(() => "");
  die(`Upload PUT failed:\n${putText}\nPaste this whole output back.`);
}

console.log(`\n✔ SUCCESS — public file_url:\n  ${fileUrl}\n`);
console.log(
  "Open that URL in a browser and confirm it's actually your skeleton image."
);
console.log("Paste this whole output back — once confirmed, this flow gets wired into lib/server/fal.ts.");
