"use client";

import { useState } from "react";

export type GenerationPhase =
  | { phase: "idle" }
  | { phase: "submitting" }
  | { phase: "polling"; id: string; status: "pending" | "processing" }
  | { phase: "succeeded"; imageUrl: string }
  | { phase: "failed"; message: string };

interface ResultStageProps {
  gen: GenerationPhase;
  /** Go back to the Direct step (keep the same skeleton). */
  onRegenerate: () => void;
  /** Start over from the Capture step. */
  onNewPose: () => void;
}

async function downloadImage(url: string) {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error("fetch failed");
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objectUrl;
    const ext = blob.type.includes("jpeg") ? "jpg" : "png";
    a.download = `visioncontrol-result.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(objectUrl);
  } catch {
    // Cross-origin without CORS: fall back to opening in a new tab.
    window.open(url, "_blank", "noopener");
  }
}

export default function ResultStage({ gen, onRegenerate, onNewPose }: ResultStageProps) {
  const [downloading, setDownloading] = useState(false);

  const handleDownload = async (url: string) => {
    setDownloading(true);
    try {
      await downloadImage(url);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <section className="hud-frame flex flex-col gap-5 border border-neutral-800/80 bg-neutral-950/60 p-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="font-mono text-[11px] uppercase tracking-[0.25em] text-cyan-400">
            03 / Result
          </span>
          <span className="font-mono text-[11px] uppercase tracking-[0.15em] text-neutral-600">
            pose-guided output
          </span>
        </div>
        <button
          type="button"
          onClick={onRegenerate}
          className="font-mono text-[11px] uppercase tracking-[0.15em] text-neutral-500 underline-offset-4 hover:text-neutral-300 hover:underline"
        >
          ◂ back to direct
        </button>
      </div>

      {gen.phase === "idle" && (
        <p className="py-14 text-center font-mono text-xs uppercase tracking-[0.2em] text-neutral-600">
          your generated image will appear here
        </p>
      )}

      {(gen.phase === "submitting" || gen.phase === "polling") && (
        <div className="relative flex flex-col items-center gap-4 overflow-hidden border border-neutral-800 bg-black/60 py-16">
          {/* scanline sweep */}
          <div
            aria-hidden
            className="scanline pointer-events-none absolute inset-x-0 top-0 h-1/4 bg-gradient-to-b from-transparent via-cyan-400/10 to-transparent"
          />
          <div
            className="h-9 w-9 animate-spin rounded-full border-2 border-neutral-700 border-t-cyan-400"
            aria-hidden
          />
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-cyan-300" role="status">
            {gen.phase === "submitting"
              ? "Transmitting pose + prompt…"
              : gen.status === "pending"
                ? "Queued — waiting for the model…"
                : "Synthesizing image…"}
          </p>
          <p className="font-mono text-[10px] uppercase tracking-[0.15em] text-neutral-600">
            usually 10–60 seconds
          </p>
        </div>
      )}

      {gen.phase === "succeeded" && (
        <div className="flex flex-col items-center gap-5">
          <div className="hud-frame border border-neutral-800 bg-black p-1">
            {/* eslint-disable-next-line @next/next/no-img-element -- provider URL, next/image not configured for it */}
            <img
              src={gen.imageUrl}
              alt="Generated result guided by your captured pose"
              className="max-h-[560px] w-auto"
            />
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => handleDownload(gen.imageUrl)}
              disabled={downloading}
              className="bg-neutral-100 px-6 py-2.5 font-mono text-xs uppercase tracking-[0.15em] text-neutral-950 transition hover:bg-white disabled:opacity-50"
            >
              {downloading ? "Preparing…" : "Download"}
            </button>
            <button
              type="button"
              onClick={onRegenerate}
              className="border border-cyan-500/50 bg-cyan-500/10 px-6 py-2.5 font-mono text-xs uppercase tracking-[0.15em] text-cyan-300 transition hover:border-cyan-400"
            >
              Generate another
            </button>
            <button
              type="button"
              onClick={onNewPose}
              className="border border-neutral-700 bg-neutral-900/80 px-6 py-2.5 font-mono text-xs uppercase tracking-[0.15em] text-neutral-300 transition hover:border-neutral-500"
            >
              New pose
            </button>
          </div>
          <p className="font-mono text-[10px] uppercase tracking-[0.15em] text-neutral-600">
            result is guided by the captured pose · exact visual details may vary
          </p>
        </div>
      )}

      {gen.phase === "failed" && (
        <div className="flex flex-col gap-4 border border-rose-500/30 bg-rose-500/5 p-5">
          <p className="font-mono text-xs tracking-wide text-rose-300">
            ▸ {gen.message}
          </p>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={onRegenerate}
              className="border border-rose-400/50 bg-rose-500/10 px-5 py-2 font-mono text-[11px] uppercase tracking-[0.15em] text-rose-200 transition hover:border-rose-300"
            >
              ◂ adjust &amp; retry
            </button>
            <button
              type="button"
              onClick={onNewPose}
              className="border border-neutral-700 px-5 py-2 font-mono text-[11px] uppercase tracking-[0.15em] text-neutral-400 transition hover:border-neutral-500"
            >
              New pose
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
