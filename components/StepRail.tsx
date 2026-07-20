"use client";

export type WizardStep = 1 | 2 | 3;

const STEPS: Array<{ n: WizardStep; label: string }> = [
  { n: 1, label: "Capture" },
  { n: 2, label: "Direct" },
  { n: 3, label: "Result" },
];

interface StepRailProps {
  step: WizardStep;
  /** Highest step the user is allowed to jump to. */
  maxReached: WizardStep;
  onNavigate: (step: WizardStep) => void;
}

export default function StepRail({ step, maxReached, onNavigate }: StepRailProps) {
  return (
    <nav aria-label="Progress" className="flex items-center gap-3">
      {STEPS.map(({ n, label }, i) => {
        const isActive = n === step;
        const isDone = n < step;
        const reachable = n <= maxReached;

        return (
          <div key={n} className="flex min-w-0 flex-1 items-center gap-3">
            {i > 0 && (
              <div
                aria-hidden
                className={`h-px flex-1 ${
                  n <= step
                    ? "bg-gradient-to-r from-cyan-500/60 to-cyan-400/20"
                    : "bg-neutral-800"
                }`}
              />
            )}
            <button
              type="button"
              onClick={() => reachable && onNavigate(n)}
              disabled={!reachable}
              aria-current={isActive ? "step" : undefined}
              className={`group flex shrink-0 items-center gap-2.5 rounded-full border px-3.5 py-1.5 transition ${
                isActive
                  ? "glow-pulse border-cyan-400/70 bg-cyan-500/10 text-cyan-300"
                  : isDone
                    ? "border-emerald-500/40 bg-emerald-500/5 text-emerald-400 hover:border-emerald-400/60"
                    : reachable
                      ? "border-neutral-700 text-neutral-400 hover:border-neutral-500"
                      : "cursor-not-allowed border-neutral-800/80 text-neutral-600"
              }`}
            >
              <span
                className={`font-mono text-[11px] ${
                  isActive ? "text-cyan-300" : isDone ? "text-emerald-400" : ""
                }`}
              >
                {isDone ? "✓" : `0${n}`}
              </span>
              <span className="font-mono text-[11px] uppercase tracking-[0.2em]">
                {label}
              </span>
            </button>
          </div>
        );
      })}
    </nav>
  );
}
