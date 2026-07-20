"use client";

import { useState } from "react";
import { ASPECT_RATIOS } from "@/lib/models";
import { PROMPT_MAX_LENGTH } from "@/lib/types";

interface PromptBarProps {
  prompt: string;
  onPromptChange: (value: string) => void;
  onGenerate: () => void;
  onReshoot: () => void;
  busy: boolean;
  canGenerate: boolean;
  /** Result URL when a generation has succeeded (enables Download). */
  resultUrl: string | null;
  quotaText: string | null;
  /** Example prompts for the currently-selected checkpoint. */
  suggestions: readonly string[];
  aspectRatioId: string;
  onAspectRatioChange: (id: string) => void;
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

/** Bottom floating bar: suggestions, ratio, prompt input + generate / re-shoot / download. */
export default function PromptBar({
  prompt,
  onPromptChange,
  onGenerate,
  onReshoot,
  busy,
  canGenerate,
  resultUrl,
  quotaText,
  suggestions,
  aspectRatioId,
  onAspectRatioChange,
}: PromptBarProps) {
  const [downloading, setDownloading] = useState(false);

  const handleDownload = async () => {
    if (!resultUrl) return;
    setDownloading(true);
    try {
      await downloadImage(resultUrl);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="flex w-full max-w-3xl flex-col items-center gap-2.5">
      {suggestions.length > 0 && !busy && (
        // Wraps upward into extra rows within a bounded height, instead of a
        // horizontally-scrolling strip — a scroll position that keeps
        // resetting (e.g. whenever the chip set changes) reads as the row
        // randomly jumping around.
        <div className="no-scrollbar flex max-h-20 w-full flex-wrap items-start justify-start gap-2 overflow-y-auto px-1 py-0.5">
          {suggestions.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => onPromptChange(s.slice(0, PROMPT_MAX_LENGTH))}
              className="whitespace-nowrap rounded-full border border-white/10 bg-black/60 px-3.5 py-1.5 font-mono text-[11px] text-neutral-300 backdrop-blur transition hover:border-cyan-400/50 hover:text-cyan-300"
            >
              {s}
            </button>
          ))}
        </div>
      )}

      <div className="flex w-full flex-wrap items-center justify-start gap-1.5 self-start px-1">
        {ASPECT_RATIOS.map((r) => (
          <button
            key={r.id}
            type="button"
            onClick={() => onAspectRatioChange(r.id)}
            disabled={busy}
            aria-pressed={r.id === aspectRatioId}
            title={`${r.label} output`}
            className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] transition disabled:cursor-not-allowed disabled:opacity-50 ${
              r.id === aspectRatioId
                ? "border-cyan-400/70 bg-cyan-500/10 text-cyan-200"
                : "border-white/10 text-neutral-400 hover:border-white/25 hover:text-neutral-200"
            }`}
          >
            <span
              aria-hidden
              className={`inline-block w-2.5 rounded-[1px] ${
                r.id === aspectRatioId ? "bg-cyan-300" : "bg-neutral-500"
              }`}
              style={{ aspectRatio: r.ratio }}
            />
            {r.label}
          </button>
        ))}
      </div>

      <div className="glass flex w-full items-center gap-2.5 rounded-full p-2.5 pl-6">
        <input
          type="text"
          value={prompt}
          onChange={(e) => onPromptChange(e.target.value.slice(0, PROMPT_MAX_LENGTH))}
          maxLength={PROMPT_MAX_LENGTH}
          disabled={busy}
          placeholder="Describe character, scene and style — the figure follows your pose…"
          aria-label="Generation prompt"
          className="min-w-0 flex-1 bg-transparent text-base text-neutral-100 placeholder:text-neutral-500 focus:outline-none disabled:opacity-60"
        />
        <span className="hidden font-mono text-[11px] text-neutral-600 sm:block">
          {prompt.length}/{PROMPT_MAX_LENGTH}
        </span>
        <button
          type="button"
          onClick={onGenerate}
          disabled={!canGenerate}
          className="shrink-0 rounded-full bg-cyan-400 px-7 py-3 font-mono text-[13px] uppercase tracking-[0.15em] text-neutral-950 transition hover:bg-cyan-300 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {busy ? "Generating…" : resultUrl ? "↻ Regenerate" : "Generate ▸"}
        </button>
        <button
          type="button"
          onClick={onReshoot}
          disabled={busy}
          className="shrink-0 rounded-full border border-white/10 px-6 py-3 font-mono text-[13px] uppercase tracking-[0.15em] text-neutral-300 transition hover:border-cyan-400/50 hover:text-cyan-300 disabled:opacity-50"
        >
          ⟲ Re-shoot
        </button>
        {resultUrl && (
          <button
            type="button"
            onClick={handleDownload}
            disabled={downloading}
            className="shrink-0 rounded-full bg-neutral-100 px-6 py-3 font-mono text-[13px] uppercase tracking-[0.15em] text-neutral-950 transition hover:bg-white disabled:opacity-50"
          >
            {downloading ? "…" : "⤓ Save"}
          </button>
        )}
      </div>
      {quotaText && (
        <span className="font-mono text-[11px] uppercase tracking-[0.15em] text-neutral-500">
          {quotaText}
        </span>
      )}
    </div>
  );
}
