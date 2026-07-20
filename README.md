# VisionControl — public cloud MVP (2026 rebuild)

**Live pose → controlled image generation.** Open your webcam, let the browser
track your body pose, capture the skeleton as a control image, write a prompt,
and generate a pose-guided image through a cloud model — all anonymously, in a
single page.

> **About this version.** VisionControl started as a local proof-of-concept
> built during a 14-week course, running against a local inference server.
> This repository is the **2026 cloud rebuild**: a standalone, publicly
> deployable MVP with browser-side pose tracking and a cloud generation
> provider. It only implements the **Live Pose Input** flow; Reference Image
> input from the original PoC is a documented future direction, not part of
> this app.

## How it works

1. **Capture stage (browser only).** [MediaPipe Tasks Vision](https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker)
   runs pose detection locally in the browser and draws a live skeleton
   overlay. Webcam frames never leave the browser.
2. **Capture pose** exports the current landmarks as a fixed **512×512
   OpenPose-format skeleton image** (color-coded limbs on black — the format
   pose ControlNets are trained on; encoded as 3-channel JPEG because browser
   PNG encoders emit RGBA, which trips models that require 3-channel input) —
   the conditioning image.
3. **Direction stage.** The user writes a prompt (max 500 characters) and
   presses Generate.
4. The server (`POST /api/generate`) validates input, applies the anonymous
   rate limit, and creates a prediction on
   [Replicate](https://replicate.com/docs/guides/run/make-art-with-stable-diffusion)
   with `prompt` + the skeleton image (the classic ControlNet contract).
5. The client polls `GET /api/generate/[id]`; the server proxies prediction
   status and returns the output URL on success. The result is shown on the
   same page with a download button.

There are **no accounts, no database, no gallery, no persistent storage** —
results exist only for the current session, served straight from the
provider's output URL.

## Architecture notes

- Next.js (App Router) + TypeScript + Tailwind CSS.
- **Provider adapter** (`lib/server/provider.ts`): all Replicate details live
  in `lib/server/` behind a small interface, guarded with `server-only`
  imports. No token, model version, or raw provider error ever reaches the
  browser bundle, network responses, or client logs.
- **Mock mode (dev only).** Without a Replicate token, `next dev` runs a local
  mock provider so the entire UI flow can be exercised; the "result" echoes
  the captured skeleton. In **production** an unconfigured deployment refuses
  to generate with a clear message — it never silently mocks.
- **Rate limiting.** Upstash Redis (REST) caps anonymous use at
  **3 generations per IP per 24 hours**. If Redis is missing in production,
  the generate route **refuses to run** (fail closed) instead of allowing
  unlimited anonymous spend.

## Local development

```bash
npm install
npm run dev
```

Open http://localhost:3000. With no environment variables set you are in
**mock mode**: camera, pose tracking, capture, prompt, polling, result and
download all work; the generated "image" is your own skeleton PNG.

**No webcam?** Use *Upload a photo* in the capture stage — the same pose
detector extracts the skeleton from a static image of a person. This is a
testing convenience for the live-pose path, not the "Reference Image"
conditioning feature (which remains a future direction).

`npm run lint` and `npm run build` must pass before deploying.

## Environment variables

Copy `.env.example` to `.env.local` and fill in. **All variables are
server-only. Never add a `NEXT_PUBLIC_` prefix** — Vercel exposes
`NEXT_PUBLIC_*` to the client bundle.

| Variable | Required | Purpose |
| --- | --- | --- |
| `REPLICATE_API_TOKEN` | prod | Replicate API token |
| `REPLICATE_MODEL_VERSION` | prod | Pinned model **version id** (see below) |
| `REPLICATE_INPUT_IMAGE_KEY` | optional | Model's input field for the conditioning image (default `image`) |
| `REPLICATE_EXTRA_INPUT` | optional | JSON merged into every model input |
| `UPSTASH_REDIS_REST_URL` | prod | Upstash Redis REST URL (rate limiting) |
| `UPSTASH_REDIS_REST_TOKEN` | prod | Upstash Redis REST token |

## Provider reality check (read this first)

We validated the pose-conditioning landscape the hard way:

- `jagilley/controlnet-pose` and `lucataco/sdxl-controlnet-openpose`
  (Replicate) run their **own** OpenPose detector — they need a photo of a
  person; a skeleton image yields an empty control map (verified in their
  source/README, and empirically: outputs ignore the pose).
- `lucataco/controlnet-union-pro` (FLUX Union Pro, Replicate) does accept a
  raw control image with `control_type:"pose"` — wiring verified in its
  source — but its pose mode follows the skeleton only weakly even at
  `control_strength` 0.7 (a known weakness of FLUX Union Pro pose).
- **fal.ai's `fal-ai/lora` endpoint** is the recommended path: it takes any
  HF SDXL checkpoint (`model_name`), a `loras` array, and `controlnets`
  whose control image is consumed **as-is** (no preprocessing) — driven by
  xinsir's openpose SDXL ControlNet, the community-standard strong one.
  This is also what powers the in-app **Model Library** (checkpoint + LoRA
  selection, curated registry in `lib/models.ts`).

Set `FAL_KEY` and the app uses fal automatically. Verify once with:

```bash
node scripts/smoke-test-fal.mjs skeleton.jpg "a dancer in neon rain, cinematic"
# optionally test a specific checkpoint / LoRA:
node scripts/smoke-test-fal.mjs skeleton.jpg "a dancer" SG161222/RealVisXL_V4.0 nerijs/pixel-art-xl
```

Note: the **first** generation with a given checkpoint/LoRA cold-loads its
weights on fal's side and can take minutes; subsequent runs are fast.

The Replicate adapter remains available (`GENERATION_PROVIDER=replicate`)
if you later find a Replicate model that consumes raw pose maps well.

## Picking and pinning the Replicate model version (only for the Replicate path)

Do **not** trust any model version hash found in docs or old code — verify one
live first, then pin it. The version is intentionally a server-side environment
variable, not hardcoded in the frontend.

1. Browse Replicate for a current ControlNet-style model that accepts a
   **human-pose conditioning image** plus a prompt (search “controlnet pose” /
   “openpose”). Note its latest *version id* and its input schema (the API tab
   shows the exact input field names).
2. Smoke-test that version with the official API, using a real skeleton PNG
   exported from this app (capture one in mock mode and download it). The
   bundled helper does the whole flow — resolve latest version, print the
   model's input field names, create a prediction, poll, print the output URL:

   ```bash
   # free: print a model's latest version + input fields, no prediction created
   node scripts/smoke-test.mjs --inspect lucataco/controlnet-union-pro

   # paid: slug form auto-resolves the latest version id
   node scripts/smoke-test.mjs lucataco/controlnet-union-pro skeleton.png "a dancer in neon rain, cinematic"
   # or test an exact version hash:
   node scripts/smoke-test.mjs <version-hash> skeleton.png "a dancer in neon rain"
   ```

   It reads `REPLICATE_API_TOKEN` / `REPLICATE_INPUT_IMAGE_KEY` /
   `REPLICATE_EXTRA_INPUT` from `.env.local`.

   **The critical trap:** many Replicate "pose" models (verified for
   `jagilley/controlnet-pose` and `lucataco/sdxl-controlnet-openpose`) run
   their **own** OpenPose detector on the input — they expect a *photo of a
   person*, and a skeleton drawing yields an empty control map that is
   silently ignored. You need a model that consumes the control image
   **as-is** (e.g. a ControlNet **Union** port with a pose `control_mode`,
   such as `lucataco/controlnet-union-pro`). This app exports OpenPose-format
   colored skeletons, which is what such models are trained on. Always eyeball
   the output before pinning.

3. Only when a prediction **succeeds end-to-end** and the output visibly
   follows the pose: set `REPLICATE_MODEL_VERSION` to that version id. If the
   model's image input is named differently (e.g. `pose_image`), set
   `REPLICATE_INPUT_IMAGE_KEY`; put model-specific tuning (steps, negative
   prompt, resolution) in `REPLICATE_EXTRA_INPUT` as JSON.
4. Repeat the same smoke test through the deployed app once before calling it
   done.

## Deploying to Vercel

1. Create the accounts you need: **Vercel**, **fal.ai** (add billing —
   generations cost real money), **Upstash** (free tier is fine).
2. In Upstash, create a Redis database and copy the **REST** URL + token.
3. Push this repo to GitHub and import it into Vercel (defaults for a Next.js
   app are fine).
4. In Vercel → Project → Settings → Environment Variables, add for
   **Production**: `FAL_KEY`, `UPSTASH_REDIS_REST_URL`,
   `UPSTASH_REDIS_REST_TOKEN`. No `NEXT_PUBLIC_` prefixes. Do **not** set
   `DISABLE_RATE_LIMIT` — its absence is what turns the limiter back on.
5. Deploy, then run one full anonymous flow on the production URL:
   camera → capture → pick a model → prompt → generate → download. Then
   generate 3 more times from the same network to confirm the 4th attempt
   is correctly blocked with the daily-limit message.

## Cost & abuse notes

- Every real generation bills your fal.ai account. The 3/IP/24 h limit is the
  only guard — keep it on (i.e. leave `DISABLE_RATE_LIMIT` unset in
  Production). If the app gets attention, watch your fal.ai spend dashboard
  and consider lowering the limit or rotating `FAL_KEY`.
- The limiter fails **closed**: if Redis is unreachable, generation stops
  rather than running unmetered.
- IP-based limits are imperfect (shared NATs, VPN rotation). Acceptable for a
  portfolio MVP; not a billing-grade defense.

## Known limitations

- Pose guidance is **guidance, not replication** — the result follows the
  captured skeleton but exact visual details vary per generation.
- Best in Chrome/Edge on desktop; pose detection model (~5 MB WASM + model)
  loads from CDNs on first use.
- Single person only; full-body poses work markedly better than partial ones.
- No persistence: refresh forgets everything, and provider output URLs expire
  after a while.

## Future directions (explicitly out of scope here)

- Reference Image input (the original PoC's second conditioning path)
- Accounts, saved generations, galleries, payments
