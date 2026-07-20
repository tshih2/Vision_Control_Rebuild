"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import ModelLibrary from "@/components/ModelLibrary";
import PromptBar from "@/components/PromptBar";
import StageCanvas, { type ConsolePhase } from "@/components/StageCanvas";
import {
  DEFAULT_ASPECT_RATIO_ID,
  DEFAULT_CHECKPOINT_ID,
  DEFAULT_LORA_ID,
  findCheckpoint,
} from "@/lib/models";
import type {
  ApiErrorBody,
  CreateGenerationRequest,
  CreateGenerationResponse,
  GenerationStateResponse,
  StatusResponse,
} from "@/lib/types";

const POLL_INTERVAL_MS = 2500;
// First run of a checkpoint/LoRA cold-loads its weights on fal's side, which
// can take several minutes — especially right after adding a batch of new
// models that have never run on this account before. 5 minutes was cutting
// that off client-side before fal had actually failed, making runs look
// "cancelled" when they may well have still succeeded. 15 minutes gives
// cold starts real room while still bounding a genuinely stuck request.
const POLL_TIMEOUT_MS = 900_000;

type GenerationPhase =
  | { phase: "idle" }
  | { phase: "submitting" }
  | { phase: "polling"; id: string; status: "pending" | "processing" }
  | { phase: "succeeded"; imageUrl: string }
  | { phase: "failed"; message: string };

function errorMessageFrom(body: unknown, fallback: string): string {
  const err = (body as ApiErrorBody | null)?.error;
  if (err && typeof err.message === "string" && err.message.length > 0) {
    return err.message;
  }
  return fallback;
}

const PHASE_COPY: Record<ConsolePhase, { title: string; hint: string }> = {
  capture: {
    title: "Capture Phase",
    hint: "Position yourself in frame — or upload a photo",
  },
  direct: {
    title: "Generation & Review",
    hint: "Pick a model, describe the scene, generate",
  },
  generating: {
    title: "Synthesizing",
    hint: "Pose-guided diffusion in progress",
  },
  result: {
    title: "Review Output",
    hint: "Save it, regenerate, or re-shoot the pose",
  },
};

export default function Home() {
  const [phase, setPhase] = useState<ConsolePhase>("capture");
  const [serverStatus, setServerStatus] = useState<StatusResponse | null>(null);
  const [skeleton, setSkeleton] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [checkpointId, setCheckpointId] = useState(DEFAULT_CHECKPOINT_ID);
  const [loraId, setLoraId] = useState(DEFAULT_LORA_ID);
  const [aspectRatioId, setAspectRatioId] = useState(DEFAULT_ASPECT_RATIO_ID);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [gen, setGen] = useState<GenerationPhase>({ phase: "idle" });
  const [elapsedSec, setElapsedSec] = useState(0);
  const pollStartedRef = useRef<number>(0);

  // ── initial server status ──────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/status", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as StatusResponse;
        if (!cancelled) {
          setServerStatus(data);
          setRemaining(data.remaining);
        }
      } catch {
        // Status stays unknown; the UI falls back to conservative defaults.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // ── capture → direct ───────────────────────────────────────────────────────
  const handleCaptured = useCallback((dataUrl: string) => {
    setSkeleton(dataUrl);
    setPhase("direct");
  }, []);

  // ── generation submit ──────────────────────────────────────────────────────
  const handleGenerate = useCallback(async () => {
    if (!skeleton || prompt.trim().length === 0) return;
    setGen({ phase: "submitting" });
    setPhase("generating");
    // Start the clock at the moment the user clicked Generate, not once
    // polling begins, so both the timeout and the on-screen elapsed timer
    // reflect the full wait the user actually experiences.
    pollStartedRef.current = Date.now();
    try {
      const payload: CreateGenerationRequest = {
        prompt: prompt.trim(),
        controlImage: skeleton,
        checkpointId,
        loraId,
        aspectRatioId,
      };
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data: unknown = await res.json().catch(() => null);

      if (!res.ok) {
        setGen({
          phase: "failed",
          message: errorMessageFrom(
            data,
            "Generation failed to start. Please try again."
          ),
        });
        if (res.status === 429) setRemaining(0);
        setPhase("direct");
        return;
      }

      const created = data as CreateGenerationResponse;
      if (created.remaining !== null) setRemaining(created.remaining);
      setGen({ phase: "polling", id: created.id, status: "pending" });
    } catch {
      setGen({
        phase: "failed",
        message: "Could not reach the server. Check your connection and try again.",
      });
      setPhase("direct");
    }
  }, [skeleton, prompt, checkpointId, loraId, aspectRatioId]);

  // ── polling ────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (gen.phase !== "polling") return;
    const id = gen.id;
    let stopped = false;
    let inFlight = false;

    const tick = async () => {
      if (stopped || inFlight) return;
      if (Date.now() - pollStartedRef.current > POLL_TIMEOUT_MS) {
        setGen({
          phase: "failed",
          message: "Generation timed out. Please try again.",
        });
        setPhase("direct");
        return;
      }
      inFlight = true;
      try {
        const res = await fetch(`/api/generate/${encodeURIComponent(id)}`, {
          cache: "no-store",
        });
        const data: unknown = await res.json().catch(() => null);
        if (stopped) return;

        if (!res.ok) {
          setGen({
            phase: "failed",
            message: errorMessageFrom(
              data,
              "Could not check the generation status. Please try again."
            ),
          });
          setPhase("direct");
          return;
        }

        const state = data as GenerationStateResponse;
        if (state.status === "succeeded" && state.imageUrl) {
          setGen({ phase: "succeeded", imageUrl: state.imageUrl });
          setPhase("result");
        } else if (state.status === "failed") {
          setGen({
            phase: "failed",
            message:
              "The generation service could not create an image this time. Please try again.",
          });
          setPhase("direct");
        } else if (state.status === "processing") {
          setGen({ phase: "polling", id, status: "processing" });
        }
        // "pending": keep current state and keep polling.
      } catch {
        // Transient network error — keep polling until the timeout.
      } finally {
        inFlight = false;
      }
    };

    const timer = setInterval(tick, POLL_INTERVAL_MS);
    tick();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-run only when the polled id changes
  }, [gen.phase === "polling" ? gen.id : null]);

  const busy = gen.phase === "submitting" || gen.phase === "polling";
  const resultUrl = gen.phase === "succeeded" ? gen.imageUrl : null;

  // ── elapsed-time readout while generating ──────────────────────────────────
  // Cold starts on a first-time model can run several minutes; without a
  // visible ticking counter that reads as "stuck" rather than "still working."
  useEffect(() => {
    if (!busy) {
      setElapsedSec(0);
      return;
    }
    const tick = () =>
      setElapsedSec(Math.max(0, Math.floor((Date.now() - pollStartedRef.current) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [busy]);

  const generationAvailable =
    (serverStatus?.configured ?? true) || (serverStatus?.mock ?? false);
  const quotaExhausted = remaining !== null && remaining <= 0;
  const canGenerate =
    skeleton !== null &&
    prompt.trim().length > 0 &&
    !busy &&
    generationAvailable &&
    !quotaExhausted;

  let quotaText: string | null = null;
  if (serverStatus?.mock) {
    quotaText = "mock mode — result echoes your skeleton";
  } else if (remaining !== null) {
    quotaText = `${remaining} / ${serverStatus?.limit ?? 3} free generations left · 24 h · anonymous`;
  } else if (serverStatus !== null && !generationAvailable) {
    quotaText = "cloud generation not configured on this deployment";
  }

  let blockerText: string | null = null;
  if (phase === "direct") {
    if (gen.phase === "failed") {
      blockerText = gen.message;
    } else if (quotaExhausted) {
      blockerText =
        "Daily free limit reached — quota resets 24 h after your first generation.";
    }
  }

  const copy = PHASE_COPY[phase];

  return (
    <main className="fixed inset-0 overflow-hidden">
      <StageCanvas
        phase={phase}
        resultUrl={resultUrl}
        hasCaptured={skeleton !== null}
        onCapture={handleCaptured}
      />

      {/* top-left: phase panel */}
      <div className="glass absolute left-6 top-6 flex flex-col gap-1.5 rounded-2xl px-6 py-5">
        <span className="text-lg font-semibold tracking-tight text-neutral-100">
          VisionControl<span className="text-cyan-400">.</span>AI
        </span>
        <span className="font-mono text-[13px] uppercase tracking-[0.2em] text-cyan-300">
          {copy.title}
        </span>
        <span className="font-mono text-xs tracking-wide text-neutral-400">
          {copy.hint}
        </span>
      </div>

      {/* top-right: status + model library */}
      <div className="absolute right-6 top-6 flex flex-col items-end gap-3">
        <div className="glass flex items-center gap-2.5 rounded-full px-4 py-2">
          <span
            aria-hidden
            className={`h-2 w-2 rounded-full ${
              serverStatus === null
                ? "bg-neutral-600"
                : serverStatus.mock
                  ? "bg-amber-400"
                  : serverStatus.configured
                    ? "bg-emerald-400"
                    : "bg-rose-400"
            }`}
          />
          <span className="font-mono text-[11px] uppercase tracking-[0.2em] text-neutral-400">
            {serverStatus === null
              ? "Linking…"
              : serverStatus.mock
                ? "Mock mode"
                : serverStatus.configured
                  ? "System online"
                  : "Offline"}
          </span>
        </div>
        {(phase === "direct" || phase === "result") && (
          <div className="step-in max-h-[calc(100vh-8rem)] overflow-y-auto">
            <ModelLibrary
              checkpointId={checkpointId}
              loraId={loraId}
              onCheckpointChange={setCheckpointId}
              onLoraChange={setLoraId}
              disabled={busy}
              skeleton={skeleton}
            />
          </div>
        )}
      </div>

      {/* generating status pill */}
      {phase === "generating" && (
        <div className="absolute inset-x-0 top-24 flex justify-center px-6">
          <div className="glass step-in flex items-center gap-3 rounded-full px-5 py-2.5">
            <div
              aria-hidden
              className="h-4 w-4 animate-spin rounded-full border-2 border-neutral-700 border-t-cyan-400"
            />
            <span className="font-mono text-[11px] uppercase tracking-[0.2em] text-cyan-300" role="status">
              {gen.phase === "polling" && gen.status === "processing"
                ? "Synthesizing image…"
                : "Queued — waiting for the model…"}
            </span>
            <span className="font-mono text-[10px] text-neutral-500">
              {elapsedSec}s elapsed
              {elapsedSec < 60
                ? " · typical run is 10–60s"
                : " · a first run of a new model can take several minutes — still working"}
            </span>
          </div>
        </div>
      )}

      {/* error / blocker pill */}
      {blockerText && (
        <div className="absolute inset-x-0 top-24 flex justify-center px-6">
          <div className="glass step-in max-w-xl rounded-2xl border-rose-500/40 px-5 py-3">
            <span className="font-mono text-[11px] tracking-wide text-rose-300">
              ▸ {blockerText}
            </span>
          </div>
        </div>
      )}

      {/* bottom: prompt bar (direct + result phases) */}
      {(phase === "direct" || phase === "result") && (
        <div className="absolute inset-x-0 bottom-12 z-10 flex justify-center px-6">
          <div className="step-in w-full max-w-3xl">
            <PromptBar
              prompt={prompt}
              onPromptChange={setPrompt}
              onGenerate={handleGenerate}
              onReshoot={() => setPhase("capture")}
              busy={busy}
              canGenerate={canGenerate}
              resultUrl={phase === "result" ? resultUrl : null}
              quotaText={quotaText}
              suggestions={findCheckpoint(checkpointId)?.suggestedPrompts ?? []}
              aspectRatioId={aspectRatioId}
              onAspectRatioChange={setAspectRatioId}
            />
          </div>
        </div>
      )}

      {/* tiny privacy footer */}
      <div className="pointer-events-none absolute bottom-1.5 left-1/2 -translate-x-1/2">
        <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-neutral-700">
          anonymous · no storage · only the skeleton leaves your browser
        </span>
      </div>
    </main>
  );
}
