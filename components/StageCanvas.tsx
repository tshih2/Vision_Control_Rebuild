"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import gsap from "gsap";
import type { PoseLandmarker } from "@mediapipe/tasks-vision";
import Portal from "@/components/Portal";
import {
  DEFAULT_VISIBILITY_THRESHOLD,
  PHOTO_VISIBILITY_THRESHOLD,
  drawOverlay,
  hasAnyPose,
  hasFullBody,
  renderControlImagePng,
  type PosePoint,
} from "@/lib/pose/skeleton";

const WASM_BASE_URL =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
// Lite model: fast enough for the live video loop.
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";
// Full model: heavier (~9 MB) but markedly better on static photos where the
// person is small in frame or partly occluded.
const PHOTO_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task";

export type ConsolePhase = "capture" | "direct" | "generating" | "result";

type CameraState = "idle" | "starting" | "on" | "denied" | "error";
type DetectorState = "idle" | "loading" | "ready" | "unavailable";

interface StageCanvasProps {
  phase: ConsolePhase;
  /** Generated output URL, shown as the stage background in the result phase. */
  resultUrl: string | null;
  hasCaptured: boolean;
  onCapture: (skeletonDataUrl: string) => void;
}

/**
 * Full-viewport stage: webcam feed / uploaded photo / generated result fill
 * the screen; the pose skeleton is drawn as a live overlay. All floating
 * chrome (panels, prompt bar) is rendered by the page on top of this.
 */
export default function StageCanvas({
  phase,
  resultUrl,
  hasCaptured,
  onCapture,
}: StageCanvasProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const landmarkerRef = useRef<PoseLandmarker | null>(null);
  const photoLandmarkerRef = useRef<PoseLandmarker | null>(null);
  const rafRef = useRef<number>(0);
  const latestLandmarksRef = useRef<PosePoint[] | null>(null);
  const lastVideoTimeRef = useRef<number>(-1);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const ambientRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLImageElement | null>(null);

  const [camera, setCamera] = useState<CameraState>("idle");
  const [detector, setDetector] = useState<DetectorState>("idle");
  const [poseInFrame, setPoseInFrame] = useState(false);
  const [fullBody, setFullBody] = useState(false);
  const [captureNote, setCaptureNote] = useState<string | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  // A still snapshot of the video frame at the exact instant "Capture pose"
  // was clicked. While set, this replaces the live <video> so the stage
  // freezes instead of continuing to follow the person's movement.
  const [frozenUrl, setFrozenUrl] = useState<string | null>(null);

  const photoMode = photoUrl !== null;

  // ── ambient motion (GSAP): drifting glow orbs behind the media ────────────
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const root = ambientRef.current;
    if (!root) return;
    const orbs = Array.from(root.querySelectorAll<HTMLElement>("[data-orb]"));
    const tweens = orbs.map((orb, i) =>
      gsap.to(orb, {
        x: i % 2 === 0 ? 70 : -60,
        y: i % 2 === 0 ? -50 : 60,
        scale: 1.18,
        duration: 14 + i * 5,
        ease: "sine.inOut",
        repeat: -1,
        yoyo: true,
      })
    );
    return () => {
      tweens.forEach((t) => t.kill());
    };
  }, []);

  // Slow Ken Burns drift on the blurred photo backdrop.
  useEffect(() => {
    if (!photoUrl) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const el = backdropRef.current;
    if (!el) return;
    const tween = gsap.fromTo(
      el,
      { scale: 1.12, xPercent: -1.5 },
      {
        scale: 1.24,
        xPercent: 1.5,
        duration: 20,
        ease: "sine.inOut",
        repeat: -1,
        yoyo: true,
      }
    );
    return () => {
      tween.kill();
    };
  }, [photoUrl]);

  // ── shared model factory ───────────────────────────────────────────────────
  const createLandmarker = useCallback(
    async (
      runningMode: "VIDEO" | "IMAGE",
      modelUrl: string,
      minConfidence?: number
    ): Promise<PoseLandmarker> => {
      const vision = await import("@mediapipe/tasks-vision");
      const fileset = await vision.FilesetResolver.forVisionTasks(WASM_BASE_URL);
      const options = {
        baseOptions: { modelAssetPath: modelUrl, delegate: "GPU" as const },
        runningMode,
        numPoses: 1,
        ...(minConfidence !== undefined
          ? {
              minPoseDetectionConfidence: minConfidence,
              minPosePresenceConfidence: minConfidence,
            }
          : {}),
      };
      try {
        return await vision.PoseLandmarker.createFromOptions(fileset, options);
      } catch {
        // Some machines cannot create a GPU delegate; fall back to CPU.
        return await vision.PoseLandmarker.createFromOptions(fileset, {
          ...options,
          baseOptions: { modelAssetPath: modelUrl, delegate: "CPU" as const },
        });
      }
    },
    []
  );

  // ── live detection loop ────────────────────────────────────────────────────
  const runLoop = useCallback(() => {
    const step = () => {
      const video = videoRef.current;
      const overlay = overlayRef.current;
      const landmarker = landmarkerRef.current;

      if (video && overlay && landmarker && video.readyState >= 2) {
        if (
          overlay.width !== video.videoWidth ||
          overlay.height !== video.videoHeight
        ) {
          overlay.width = video.videoWidth;
          overlay.height = video.videoHeight;
        }

        if (video.currentTime !== lastVideoTimeRef.current) {
          lastVideoTimeRef.current = video.currentTime;
          try {
            const result = landmarker.detectForVideo(video, performance.now());
            const landmarks = (result.landmarks?.[0] ?? null) as
              | PosePoint[]
              | null;
            latestLandmarksRef.current = landmarks;

            const ctx = overlay.getContext("2d");
            if (ctx) {
              if (landmarks && landmarks.length > 0) {
                drawOverlay(ctx, landmarks, overlay.width, overlay.height);
              } else {
                ctx.clearRect(0, 0, overlay.width, overlay.height);
              }
            }

            const anyPose = !!landmarks && hasAnyPose(landmarks);
            setPoseInFrame(anyPose);
            setFullBody(!!landmarks && hasFullBody(landmarks));
          } catch {
            // A single failed frame is not fatal; keep the loop running.
          }
        }
      }
      rafRef.current = requestAnimationFrame(step);
    };
    rafRef.current = requestAnimationFrame(step);
  }, []);

  const loadDetector = useCallback(async (): Promise<boolean> => {
    if (landmarkerRef.current) return true;
    setDetector("loading");
    try {
      landmarkerRef.current = await createLandmarker("VIDEO", MODEL_URL);
      setDetector("ready");
      return true;
    } catch {
      setDetector("unavailable");
      return false;
    }
  }, [createLandmarker]);

  const stopCamera = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCamera("idle");
    setPoseInFrame(false);
    setFullBody(false);
    setFrozenUrl(null);
  }, []);

  const clearPhoto = useCallback(() => {
    if (photoUrl) URL.revokeObjectURL(photoUrl);
    setPhotoUrl(null);
    latestLandmarksRef.current = null;
    const overlay = overlayRef.current;
    const ctx = overlay?.getContext("2d");
    if (overlay && ctx) ctx.clearRect(0, 0, overlay.width, overlay.height);
  }, [photoUrl]);

  const enableCamera = useCallback(async () => {
    setCaptureNote(null);
    setFrozenUrl(null);
    clearPhoto();
    setCamera("starting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) return;
      video.srcObject = stream;
      await video.play();
      setCamera("on");

      const ok = await loadDetector();
      if (ok) runLoop();
    } catch (err) {
      if (err instanceof DOMException && err.name === "NotAllowedError") {
        setCamera("denied");
      } else {
        setCamera("error");
      }
    }
  }, [clearPhoto, loadDetector, runLoop]);

  // ── photo upload (also the no-webcam path) ─────────────────────────────────
  const handlePhotoFile = useCallback(
    async (file: File) => {
      setCaptureNote(null);
      setPhotoBusy(true);
      stopCamera();
      if (photoUrl) URL.revokeObjectURL(photoUrl);

      const url = URL.createObjectURL(file);
      try {
        const img = new Image();
        img.src = url;
        await img.decode();

        if (!photoLandmarkerRef.current) {
          // Full model + lower confidence: static photos are harder than
          // live video (small figures, occlusions, no temporal tracking).
          photoLandmarkerRef.current = await createLandmarker(
            "IMAGE",
            PHOTO_MODEL_URL,
            0.3
          );
        }
        const result = photoLandmarkerRef.current.detect(img);
        const landmarks = (result.landmarks?.[0] ?? null) as PosePoint[] | null;

        setPhotoUrl(url);

        const threshold = PHOTO_VISIBILITY_THRESHOLD;
        const overlay = overlayRef.current;
        if (overlay) {
          overlay.width = img.naturalWidth;
          overlay.height = img.naturalHeight;
          const ctx = overlay.getContext("2d");
          if (ctx) {
            ctx.clearRect(0, 0, overlay.width, overlay.height);
            if (landmarks) {
              drawOverlay(ctx, landmarks, overlay.width, overlay.height, threshold);
            }
          }
        }

        if (!landmarks || !hasAnyPose(landmarks, threshold)) {
          latestLandmarksRef.current = null;
          setCaptureNote(
            landmarks
              ? "A person was found but the pose is too uncertain — try a photo where the body is larger and clearer."
              : "No body pose detected in this photo — try one with a clearly visible person."
          );
          return;
        }

        latestLandmarksRef.current = landmarks;
        const aspect = img.naturalWidth / Math.max(1, img.naturalHeight);
        onCapture(renderControlImagePng(landmarks, aspect, threshold));
      } catch {
        URL.revokeObjectURL(url);
        setPhotoUrl(null);
        setCaptureNote(
          "Could not process this photo. Try a JPG or PNG with a visible person."
        );
      } finally {
        setPhotoBusy(false);
      }
    },
    [createLandmarker, onCapture, photoUrl, stopCamera]
  );

  useEffect(() => {
    return () => {
      cancelAnimationFrame(rafRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      landmarkerRef.current?.close();
      landmarkerRef.current = null;
      photoLandmarkerRef.current?.close();
      photoLandmarkerRef.current = null;
    };
  }, []);

  // Leaving the result phase (re-shoot / regenerate) always closes the
  // lightbox rather than leaving it stranded open over the wrong phase.
  useEffect(() => {
    if (phase !== "result") setLightboxOpen(false);
  }, [phase]);

  useEffect(() => {
    if (!lightboxOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightboxOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxOpen]);

  // ── live capture ───────────────────────────────────────────────────────────
  const capturePose = useCallback(() => {
    const landmarks = latestLandmarksRef.current;
    const video = videoRef.current;
    if (!landmarks || !video || !hasAnyPose(landmarks)) {
      setCaptureNote("No pose detected right now — step back so your body is in frame.");
      return;
    }
    try {
      const aspect = video.videoWidth / Math.max(1, video.videoHeight);
      // mirror: true — the live preview is shown horizontally flipped (see
      // mirrorClass below) so it feels like looking in a mirror, but the
      // landmarks themselves are detected on the raw, unmirrored frame.
      // Without flipping here, the exported skeleton comes out left/right
      // reversed relative to what the user actually saw of themselves.
      onCapture(
        renderControlImagePng(landmarks, aspect, DEFAULT_VISIBILITY_THRESHOLD, true)
      );

      // Freeze the stage at this exact instant instead of continuing to show
      // the live feed: snapshot the current raw video frame (unmirrored —
      // the same CSS mirror class used on <video> is reapplied when this is
      // rendered, so it lines up with the already-frozen overlay drawing)
      // and stop the detection loop so nothing keeps updating underneath it.
      const snap = document.createElement("canvas");
      snap.width = video.videoWidth;
      snap.height = video.videoHeight;
      const sctx = snap.getContext("2d");
      if (sctx) {
        sctx.drawImage(video, 0, 0, snap.width, snap.height);
        setFrozenUrl(snap.toDataURL("image/jpeg", 0.92));
      }
      cancelAnimationFrame(rafRef.current);
    } catch {
      setCaptureNote("Could not export the skeleton image. Please try again.");
    }
  }, [onCapture]);

  // Re-shoot brings the phase back to "capture" — resume live tracking
  // instead of leaving the frozen snapshot on screen.
  useEffect(() => {
    if (phase !== "capture" || !frozenUrl) return;
    setFrozenUrl(null);
    if (camera === "on" && detector === "ready") runLoop();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run only on phase transitions back into "capture"
  }, [phase]);

  const cameraOn = camera === "on";
  const hasSource = cameraOn || photoMode;
  const canCapture =
    phase === "capture" && !photoMode && cameraOn && detector === "ready" && poseInFrame;

  // ── status line (capture phase only) ───────────────────────────────────────
  let statusText: string | null = null;
  let statusTone: "neutral" | "ok" | "warn" | "err" = "neutral";
  if (phase === "capture") {
    if (photoBusy) {
      statusText = "Analyzing photo…";
    } else if (photoMode) {
      statusText = latestLandmarksRef.current
        ? "Pose extracted from photo."
        : "No pose in this photo yet.";
      statusTone = latestLandmarksRef.current ? "ok" : "warn";
    } else if (camera === "starting") {
      statusText = "Requesting camera permission…";
    } else if (camera === "denied") {
      statusText =
        "Camera permission denied — allow it in browser settings, or upload a photo.";
      statusTone = "err";
    } else if (camera === "error") {
      statusText =
        "Could not start the camera. You can upload a photo instead.";
      statusTone = "err";
    } else if (cameraOn && detector === "loading") {
      statusText = "Loading pose detection model…";
    } else if (cameraOn && detector === "unavailable") {
      statusText =
        "Pose detection unavailable in this browser — try Chrome or Edge on desktop.";
      statusTone = "err";
    } else if (cameraOn && detector === "ready" && !poseInFrame) {
      statusText = "No body detected — make sure you are visible in the frame.";
      statusTone = "warn";
    } else if (cameraOn && detector === "ready" && poseInFrame && !fullBody) {
      statusText = "Tracking pose — full body not fully visible.";
      statusTone = "warn";
    } else if (cameraOn && detector === "ready" && fullBody) {
      statusText = "Tracking full body pose.";
      statusTone = "ok";
    }
  }

  const toneClass = {
    neutral: "text-neutral-400",
    ok: "text-emerald-400",
    warn: "text-amber-400",
    err: "text-rose-400",
  }[statusTone];

  const mirrorClass = photoMode ? "" : " -scale-x-100";
  // Photos must be fully visible (object-contain, letterboxed over the
  // ambient layer); live video fills the frame.
  const fitClass = photoMode ? "object-contain" : "object-cover";
  const showOverlay = phase === "capture" || phase === "direct";

  return (
    <div className="absolute inset-0 overflow-hidden bg-[#04060c]">
      {/* Ambient layer: drifting glow orbs (GSAP), visible in letterbox areas. */}
      <div ref={ambientRef} className="absolute inset-0" aria-hidden>
        <div
          data-orb
          className="absolute -left-24 top-1/4 h-96 w-96 rounded-full bg-cyan-500/15 blur-3xl"
        />
        <div
          data-orb
          className="absolute -right-20 top-8 h-80 w-80 rounded-full bg-violet-500/12 blur-3xl"
        />
        <div
          data-orb
          className="absolute bottom-0 left-1/3 h-72 w-72 rounded-full bg-blue-500/10 blur-3xl"
        />
      </div>

      {/* Live media layers — mirrored so movement feels natural; the exported
          control image is never mirrored. */}
      <video
        ref={videoRef}
        playsInline
        muted
        className={`absolute inset-0 h-full w-full object-cover${mirrorClass}${
          photoMode || phase === "result" || frozenUrl ? " hidden" : ""
        }`}
      />
      {/* Frozen snapshot of the video at the instant "Capture pose" was
          clicked — shown in place of the live feed so the stage stops
          following movement once a pose has been captured. */}
      {frozenUrl && !photoMode && phase !== "result" && (
        // eslint-disable-next-line @next/next/no-img-element -- local canvas snapshot data URL
        <img
          src={frozenUrl}
          alt="Captured pose frame"
          className={`absolute inset-0 h-full w-full object-cover${mirrorClass}`}
        />
      )}
      {/* Only while directing/generating — the result phase has its own
          backdrop below, and without this gate the original photo kept
          showing through the letterbox around the generated result. */}
      {photoMode && phase !== "result" && (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element -- blurred backdrop */}
          <img
            ref={backdropRef}
            src={photoUrl}
            alt=""
            aria-hidden
            className="absolute inset-0 h-full w-full scale-110 object-cover opacity-30 blur-2xl"
          />
          {/* eslint-disable-next-line @next/next/no-img-element -- local object URL preview */}
          <img
            src={photoUrl}
            alt="Uploaded pose reference"
            className="absolute inset-0 h-full w-full object-contain"
          />
        </>
      )}
      <canvas
        ref={overlayRef}
        className={`absolute inset-0 h-full w-full ${fitClass}${mirrorClass}${
          showOverlay ? "" : " hidden"
        }`}
      />

      {/* Dim the live feed while directing / generating so panels read well. */}
      {(phase === "direct" || phase === "generating") && hasSource && (
        <div className="absolute inset-0 bg-black/35" aria-hidden />
      )}

      {/* Generating: scanline sweep. */}
      {phase === "generating" && (
        <div className="absolute inset-0" aria-hidden>
          <div className="scanline absolute inset-x-0 top-0 h-1/4 bg-gradient-to-b from-transparent via-cyan-400/15 to-transparent" />
        </div>
      )}

      {/* Result: blurred backdrop + contained sharp output. */}
      {phase === "result" && resultUrl && (
        <div className="absolute inset-0">
          {/* eslint-disable-next-line @next/next/no-img-element -- provider URL backdrop */}
          <img
            src={resultUrl}
            alt=""
            aria-hidden
            className="absolute inset-0 h-full w-full scale-110 object-cover opacity-40 blur-2xl"
          />
          {/* eslint-disable-next-line @next/next/no-img-element -- provider URL, next/image not configured */}
          <img
            src={resultUrl}
            alt="Generated result guided by your captured pose"
            onClick={() => setLightboxOpen(true)}
            className="absolute inset-0 m-auto max-h-[80%] max-w-[86%] cursor-zoom-in border border-white/15 object-contain shadow-2xl shadow-black/60 transition hover:border-cyan-400/40"
          />
          <button
            type="button"
            onClick={() => setLightboxOpen(true)}
            className="glass absolute bottom-4 right-4 rounded-full px-3.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.15em] text-neutral-300 transition hover:border-cyan-400/50 hover:text-cyan-300"
          >
            ⤢ Enlarge
          </button>
        </div>
      )}

      {/* Fullscreen lightbox for the result image. */}
      {phase === "result" && resultUrl && lightboxOpen && (
        <Portal>
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-6 backdrop-blur-sm"
            onClick={() => setLightboxOpen(false)}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- provider URL, next/image not configured */}
            <img
              src={resultUrl}
              alt="Generated result, enlarged"
              className="max-h-[92vh] max-w-[92vw] object-contain shadow-2xl shadow-black/70"
            />
            <button
              type="button"
              onClick={() => setLightboxOpen(false)}
              aria-label="Close"
              className="glass absolute right-6 top-6 rounded-full px-3.5 py-2 font-mono text-xs text-neutral-300 transition hover:border-cyan-400/50 hover:text-cyan-300"
            >
              ✕ Close
            </button>
          </div>
        </Portal>
      )}

      {/* Intro state — nothing to show yet. */}
      {phase === "capture" && !hasSource && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-5">
          <p className="max-w-sm text-center text-sm text-neutral-400">
            Your camera feed appears here with a live skeleton overlay. Strike a
            pose, capture it, and direct the generation.
          </p>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={enableCamera}
              disabled={camera === "starting" || photoBusy}
              className="rounded-full bg-cyan-400 px-6 py-2.5 font-mono text-xs uppercase tracking-[0.15em] text-neutral-950 transition hover:bg-cyan-300 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {camera === "starting" ? "Starting…" : "Enable camera"}
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={photoBusy}
              className="glass rounded-full px-6 py-2.5 font-mono text-xs uppercase tracking-[0.15em] text-neutral-300 transition hover:border-cyan-400/50 hover:text-cyan-300 disabled:opacity-50"
            >
              {photoBusy ? "Analyzing…" : "Upload a photo"}
            </button>
          </div>
          <p className="font-mono text-[10px] uppercase tracking-[0.15em] text-neutral-600">
            no webcam? a photo of a person works
          </p>
        </div>
      )}

      {/* Capture-phase floating controls. */}
      {phase === "capture" && hasSource && (
        <div className="absolute inset-x-0 bottom-8 flex flex-col items-center gap-3 px-6">
          {statusText && (
            <div className="glass rounded-full px-4 py-1.5">
              <span className={`font-mono text-[11px] tracking-wide ${toneClass}`} role="status">
                ▸ {statusText}
              </span>
            </div>
          )}
          {captureNote && (
            <div className="glass rounded-full px-4 py-1.5">
              <span className="font-mono text-[11px] tracking-wide text-amber-300">
                {captureNote}
              </span>
            </div>
          )}
          <div className="glass flex items-center gap-2 rounded-full p-2">
            <button
              type="button"
              onClick={capturePose}
              disabled={!canCapture}
              className="rounded-full bg-neutral-100 px-6 py-2.5 font-mono text-xs uppercase tracking-[0.15em] text-neutral-950 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-40"
            >
              ◉ Capture pose
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={photoBusy}
              className="rounded-full border border-white/10 px-5 py-2.5 font-mono text-xs uppercase tracking-[0.15em] text-neutral-300 transition hover:border-cyan-400/50 hover:text-cyan-300 disabled:opacity-50"
            >
              {photoMode ? "Another photo" : "Upload photo"}
            </button>
            {photoMode ? (
              <button
                type="button"
                onClick={() => {
                  clearPhoto();
                  setCaptureNote(null);
                }}
                className="rounded-full px-4 py-2.5 font-mono text-[11px] uppercase tracking-[0.15em] text-neutral-500 transition hover:text-neutral-300"
              >
                Clear
              </button>
            ) : (
              cameraOn && (
                <button
                  type="button"
                  onClick={stopCamera}
                  className="rounded-full px-4 py-2.5 font-mono text-[11px] uppercase tracking-[0.15em] text-neutral-500 transition hover:text-neutral-300"
                >
                  Stop
                </button>
              )
            )}
          </div>
          {hasCaptured && (
            <p className="font-mono text-[10px] uppercase tracking-[0.15em] text-emerald-400/90">
              pose locked — recapture any time
            </p>
          )}
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handlePhotoFile(file);
          e.target.value = "";
        }}
      />
    </div>
  );
}
