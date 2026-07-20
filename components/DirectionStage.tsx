"use client";

import { PROMPT_MAX_LENGTH } from "@/lib/types";

const EXAMPLE_PROMPTS = [
  "A cyberpunk dancer in neon-lit rain, cinematic lighting, ultra detailed",
  "A marble statue of an athlete in a sunlit museum hall, photorealistic",
  "A watercolor astronaut floating above a pastel planet, soft light",
];

interface DirectionStageProps {
  prompt: string;
  onPromptChange: (value: string) => void;
  onGenerate: () => void;
  onBack: () => void;
  busy: boolean;
  /** The captured OpenPose control image (data URL); null if not captured. */
  skeleton: string | null;
  /** Cloud generation configured on the server (or mock active in dev). */
  serverConfigured: boolean;
  mock: boolean;
  statusKnown: boolean;
  remaining: number | null;
  limit: number;
}

export default function DirectionStage({
  prompt,
  onPromptChange,
  onGenerate,
  onBack,
  busy,
  skeleton,
  serverConfigured,
  mock,
  statusKnown,
  remaining,
  limit,
}: DirectionStageProps) {
  const hasSkeleton = skeleton !== null;
  const promptOk = prompt.trim().length > 0 && prompt.length <= PROMPT_MAX_LENGTH;
  const quotaExhausted = remaining !== null && remaining <= 0;
  const generationAvailable = serverConfigured || mock;

  const canGenerate =
    hasSkeleton && promptOk && !busy && generationAvailable && !quotaExhausted;

  let hint: string | null = null;
  if (!hasSkeleton) {
    hint = "Capture a pose first — generation is guided by your skeleton.";
  } else if (statusKnown && !generationAvailable) {
    hint = "Cloud generation isn't set up on this deployment yet, so the generate step is disabled.";
  } else if (quotaExhausted) {
    hint = "You've used all free generations for today. Quota resets 24 h after your first generation.";
  } else if (!promptOk && prompt.length > 0) {
    hint = `Prompt must be 1–${PROMPT_MAX_LENGTH} characters.`;
  }

  return (
    <section className="hud-frame flex flex-col gap-5 border border-neutral-800/80 bg-neutral-950/60 p-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="font-mono text-[11px] uppercase tracking-[0.25em] text-cyan-400">
            02 / Direct
          </span>
          <span className="font-mono text-[11px] uppercase tracking-[0.15em] text-neutral-600">
            describe the scene
          </span>
        </div>
        <button
          type="button"
          onClick={onBack}
          className="font-mono text-[11px] uppercase tracking-[0.15em] text-neutral-500 underline-offset-4 hover:text-neutral-300 hover:underline"
        >
          ◂ back to capture
        </button>
      </div>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-[200px,1fr]">
        <div className="flex flex-col gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-neutral-500">
            Control signal
          </span>
          <div className="relative aspect-square w-full overflow-hidden border border-neutral-800 bg-black">
            {skeleton ? (
              /* eslint-disable-next-line @next/next/no-img-element -- local data URL preview */
              <img
                src={skeleton}
                alt="Captured pose skeleton that will guide generation"
                className="h-full w-full object-contain"
              />
            ) : (
              <div className="flex h-full items-center justify-center p-3 text-center font-mono text-[10px] uppercase tracking-[0.15em] text-neutral-600">
                no skeleton
              </div>
            )}
          </div>
          <span className="font-mono text-[10px] tracking-wide text-neutral-600">
            The figure will follow this pose.
          </span>
        </div>

        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <label
              htmlFor="prompt"
              className="font-mono text-[10px] uppercase tracking-[0.2em] text-neutral-500"
            >
              Character · scene · style
            </label>
            <textarea
              id="prompt"
              value={prompt}
              onChange={(e) => onPromptChange(e.target.value.slice(0, PROMPT_MAX_LENGTH))}
              maxLength={PROMPT_MAX_LENGTH}
              rows={5}
              placeholder="e.g. A sci-fi explorer on a desert planet at golden hour, film grain…"
              className="w-full resize-none border border-neutral-800 bg-neutral-950 p-3.5 text-sm text-neutral-100 placeholder:text-neutral-600 focus:border-cyan-500 focus:outline-none focus:ring-1 focus:ring-cyan-500/40"
            />
            <div className="text-right font-mono text-[10px] text-neutral-600">
              {prompt.length} / {PROMPT_MAX_LENGTH}
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-neutral-500">
              Presets — fills the prompt only, nothing is generated yet
            </span>
            <div className="flex flex-wrap gap-2">
              {EXAMPLE_PROMPTS.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => onPromptChange(example)}
                  className="border border-neutral-700 bg-neutral-900/80 px-3 py-1.5 font-mono text-[11px] text-neutral-300 transition hover:border-cyan-500/60 hover:text-cyan-300"
                >
                  {example.split(",")[0]}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 border-t border-neutral-800/60 pt-4">
            <button
              type="button"
              onClick={onGenerate}
              disabled={!canGenerate}
              className="glow-pulse bg-cyan-400 px-7 py-3 font-mono text-xs uppercase tracking-[0.2em] text-neutral-950 transition hover:bg-cyan-300 disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
            >
              {busy ? "Generating…" : "Generate ▸"}
            </button>
            <div className="font-mono text-[11px] tracking-wide text-neutral-500">
              {mock ? (
                <span>mock mode — results echo your skeleton</span>
              ) : remaining !== null ? (
                <span>
                  <span className="text-neutral-200">{remaining}</span>
                  <span> / {limit} free generations left · 24 h · anonymous</span>
                </span>
              ) : (
                <span>free anonymous use: {limit} generations / 24 h</span>
              )}
            </div>
          </div>

          {hint && (
            <p className="font-mono text-[11px] tracking-wide text-amber-400/90">
              ▸ {hint}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
