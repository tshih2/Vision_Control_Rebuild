"use client";

import { useEffect, useState } from "react";
import Portal from "@/components/Portal";
import { CHECKPOINTS, LORAS } from "@/lib/models";

interface ModelLibraryProps {
  checkpointId: string;
  loraId: string;
  onCheckpointChange: (id: string) => void;
  onLoraChange: (id: string) => void;
  disabled: boolean;
  /** Captured control image, shown as the pose signal thumbnail. */
  skeleton: string | null;
}

/** Shared shape both CHECKPOINTS and LORAS satisfy — enough to render a card. */
interface CardOption {
  id: string;
  name: string;
  tagline: string;
  pattern: string;
  thumbUrl?: string;
}

type BrowseTarget = "checkpoint" | "lora" | null;

/**
 * Fills its parent box with the reference image: a blurred cover layer fills
 * every edge, a sharp contain layer sits on top so nothing is ever cropped —
 * oversized images shrink to fit, undersized ones are padded by the blur
 * instead of leaving bare gaps.
 */
function FitImage({
  src,
  alt,
  className = "",
}: {
  src: string;
  alt: string;
  className?: string;
}) {
  // NOTE: this div itself must carry the absolute+inset-0 sizing (not a
  // separate wrapper around it) — an intermediate plain <div> here has zero
  // intrinsic height (its only content is absolutely-positioned), so the
  // images inside would collapse to nothing whenever that wrapper briefly
  // becomes a positioning context (e.g. during a CSS transform animation).
  return (
    <div className={`absolute inset-0 ${className}`}>
      {/* eslint-disable-next-line @next/next/no-img-element -- external reference image */}
      <img
        src={src}
        alt=""
        aria-hidden
        className="absolute inset-0 h-full w-full scale-110 object-cover opacity-50 blur-xl"
      />
      {/* eslint-disable-next-line @next/next/no-img-element -- external reference image */}
      <img src={src} alt={alt} className="absolute inset-0 h-full w-full object-contain" />
    </div>
  );
}

function CardArrow({
  edge,
  onClick,
  disabled,
  label,
}: {
  edge: "left" | "right";
  onClick: () => void;
  disabled: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className={`absolute top-1/2 z-10 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/55 text-lg leading-none text-neutral-200 backdrop-blur transition hover:border-cyan-400/60 hover:text-cyan-300 disabled:cursor-not-allowed disabled:opacity-30 ${
        edge === "left" ? "left-2" : "right-2"
      }`}
    >
      {edge === "left" ? "‹" : "›"}
    </button>
  );
}

/** Small grid icon that opens the "browse all" modal for this selector. */
function BrowseAllButton({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="grid shrink-0 grid-cols-2 gap-[3px] rounded-md border border-white/10 p-1.5 text-neutral-400 transition hover:border-cyan-400/50 hover:text-cyan-300"
    >
      {Array.from({ length: 4 }).map((_, i) => (
        <span key={i} aria-hidden className="h-1.5 w-1.5 rounded-[1.5px] bg-current" />
      ))}
    </button>
  );
}

/**
 * A single "trading card" selector — big official reference image front and
 * center, with left/right arrows (and jump-dots) to browse the option set.
 */
function CardSelector({
  label,
  options,
  selectedId,
  onChange,
  disabled,
  aspectClass,
  onBrowseAll,
}: {
  label: string;
  options: readonly CardOption[];
  selectedId: string;
  onChange: (id: string) => void;
  disabled: boolean;
  aspectClass: string;
  onBrowseAll: () => void;
}) {
  const index = Math.max(
    0,
    options.findIndex((o) => o.id === selectedId)
  );
  const current = options[index] ?? options[0];

  const step = (delta: number) => {
    const next = (index + delta + options.length) % options.length;
    onChange(options[next].id);
  };

  return (
    <div className="flex flex-col gap-2.5">
      <div
        className={`group relative overflow-hidden rounded-xl border border-cyan-400/40 bg-white/[0.03] ${aspectClass}`}
      >
        {current.thumbUrl ? (
          <FitImage
            key={current.id}
            src={current.thumbUrl}
            alt={`${current.name} style reference`}
            className="step-in"
          />
        ) : (
          <div
            key={current.id}
            aria-hidden
            className="step-in h-full w-full"
            style={{ background: current.pattern }}
          />
        )}

        <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/40 to-transparent p-3 pt-9">
          <span className="block truncate text-[15px] text-neutral-100">
            {current.name}
          </span>
          <span className="block truncate font-mono text-[11px] tracking-wide text-neutral-400">
            {current.tagline}
          </span>
        </div>

        {options.length > 1 && (
          <>
            <CardArrow
              edge="left"
              onClick={() => step(-1)}
              disabled={disabled}
              label={`Previous ${label.toLowerCase()}`}
            />
            <CardArrow
              edge="right"
              onClick={() => step(1)}
              disabled={disabled}
              label={`Next ${label.toLowerCase()}`}
            />
          </>
        )}
      </div>

      {options.length > 1 && (
        <div className="flex items-center justify-center gap-1.5">
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              onClick={() => onChange(o.id)}
              disabled={disabled}
              aria-label={`Select ${o.name}`}
              aria-current={o.id === current.id}
              className={`h-1.5 rounded-full transition-all ${
                o.id === current.id
                  ? "w-4 bg-cyan-400"
                  : "w-1.5 bg-white/20 hover:bg-white/40"
              }`}
            />
          ))}
        </div>
      )}

      <button
        type="button"
        onClick={onBrowseAll}
        disabled={disabled}
        className="self-center font-mono text-[10px] uppercase tracking-[0.15em] text-neutral-500 transition hover:text-cyan-300 disabled:opacity-50"
      >
        browse all ({options.length})
      </button>
    </div>
  );
}

/** Centered overlay grid showing every option at once. */
function BrowseModal({
  title,
  options,
  selectedId,
  onSelect,
  onClose,
}: {
  title: string;
  options: readonly CardOption[];
  selectedId: string;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <Portal>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-6 backdrop-blur-sm"
        onClick={onClose}
      >
        <div
          className="glass w-full max-w-3xl overflow-y-auto rounded-2xl p-6"
          style={{ maxHeight: "82vh" }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="mb-5 flex items-center justify-between">
            <span className="font-mono text-sm uppercase tracking-[0.2em] text-cyan-300">
              ◈ {title}
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="rounded-full border border-white/10 px-3 py-1.5 font-mono text-xs text-neutral-400 transition hover:border-cyan-400/50 hover:text-cyan-300"
            >
              ✕ Close
            </button>
          </div>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            {options.map((o) => {
              const selected = o.id === selectedId;
              return (
                <button
                  key={o.id}
                  type="button"
                  onClick={() => {
                    onSelect(o.id);
                    onClose();
                  }}
                  aria-current={selected}
                  className={`flex flex-col gap-2 rounded-xl border p-2.5 text-left transition ${
                    selected
                      ? "border-cyan-400/70 bg-cyan-500/10"
                      : "border-white/10 bg-white/[0.03] hover:border-white/25"
                  }`}
                >
                  <div className="relative aspect-[4/3] overflow-hidden rounded-lg">
                    {o.thumbUrl ? (
                      <FitImage src={o.thumbUrl} alt={`${o.name} style reference`} />
                    ) : (
                      <div
                        aria-hidden
                        className="absolute inset-0"
                        style={{ background: o.pattern }}
                      />
                    )}
                  </div>
                  <span
                    className={`truncate text-sm ${selected ? "text-cyan-200" : "text-neutral-200"}`}
                  >
                    {o.name}
                  </span>
                  <span className="truncate font-mono text-[11px] tracking-wide text-neutral-500">
                    {o.tagline}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </Portal>
  );
}

/**
 * Floating Model Library — two independent panels (Checkpoint, Style LoRA),
 * each a "trading card" you browse with ‹ › arrows, dots, or the grid icon
 * that opens a full browse-all overlay. Ids come from the curated registry
 * in lib/models.ts; the server refuses anything outside it.
 */
export default function ModelLibrary({
  checkpointId,
  loraId,
  onCheckpointChange,
  onLoraChange,
  disabled,
  skeleton,
}: ModelLibraryProps) {
  const [browsing, setBrowsing] = useState<BrowseTarget>(null);

  return (
    <>
      <div className="flex flex-col gap-3">
        <aside className="glass flex w-96 flex-col gap-4 rounded-2xl p-5">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs uppercase tracking-[0.2em] text-cyan-300">
              ◈ Checkpoint
            </span>
            <div className="flex items-center gap-2">
              {skeleton && (
                <div
                  className="flex items-center gap-1.5"
                  title="This exact captured pose is sent with every generation, including Regenerate — it only changes when you re-shoot."
                >
                  <div className="h-9 w-9 overflow-hidden rounded-md border border-emerald-400/40 bg-black">
                    {/* eslint-disable-next-line @next/next/no-img-element -- local data URL thumb */}
                    <img
                      src={skeleton}
                      alt="Captured pose skeleton"
                      className="h-full w-full object-contain"
                    />
                  </div>
                  <span className="font-mono text-[9px] uppercase tracking-wide text-emerald-400/90">
                    pose locked
                  </span>
                </div>
              )}
              <BrowseAllButton
                onClick={() => setBrowsing("checkpoint")}
                label="Browse all checkpoints"
              />
            </div>
          </div>
          <CardSelector
            label="Checkpoint"
            options={CHECKPOINTS}
            selectedId={checkpointId}
            onChange={onCheckpointChange}
            disabled={disabled}
            aspectClass="aspect-[4/3]"
            onBrowseAll={() => setBrowsing("checkpoint")}
          />
        </aside>

        <aside className="glass flex w-96 flex-col gap-4 rounded-2xl p-5">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs uppercase tracking-[0.2em] text-cyan-300">
              ◈ Style LoRA
            </span>
            <BrowseAllButton onClick={() => setBrowsing("lora")} label="Browse all style LoRAs" />
          </div>
          <CardSelector
            label="Style LoRA"
            options={LORAS}
            selectedId={loraId}
            onChange={onLoraChange}
            disabled={disabled}
            aspectClass="aspect-[16/9]"
            onBrowseAll={() => setBrowsing("lora")}
          />
          <p className="font-mono text-[10px] uppercase tracking-[0.12em] leading-relaxed text-neutral-600">
            first run of a model may take longer while weights load
          </p>
        </aside>
      </div>

      {browsing === "checkpoint" && (
        <BrowseModal
          title="All Checkpoints"
          options={CHECKPOINTS}
          selectedId={checkpointId}
          onSelect={onCheckpointChange}
          onClose={() => setBrowsing(null)}
        />
      )}
      {browsing === "lora" && (
        <BrowseModal
          title="All Style LoRAs"
          options={LORAS}
          selectedId={loraId}
          onSelect={onLoraChange}
          onClose={() => setBrowsing(null)}
        />
      )}
    </>
  );
}
