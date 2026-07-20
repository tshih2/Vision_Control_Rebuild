"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { PoseLandmarker } from "@mediapipe/tasks-vision";
import {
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

type CameraState = "idle" | "starting" | "on" | "denied" | "error";
type DetectorState = "idle" | "loading" | "ready" | "unavailable";

interface CaptureStageProps {
  onCapture: (skeletonPngDataUrl: string) => void;
  hasCaptured: boolean;
  onContinue: () => void;
}

export default function CaptureStage({
  onCapture,
  hasCaptured,
  onContinue,
}: CaptureStageProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const landmarkerRef = useRef<PoseLandmarker | null>(null);
  const photoLandmarkerRef = useRef<PoseLandmarker | null>(null);
  const rafRef = useRef<number>(0);
  const latestLandmarksRef = useRef<PosePoint[] | null>(null);
  const lastVideoTimeRef = useRef<number>(-1);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [camera, setCamera] = useState<CameraState>("idle");
  const [detector, setDetector] = useState<DetectorState>("idle");
  const [poseInFrame, setPoseInFrame] = useState(false);
  const [fullBody, setFullBody] = useState(false);
  const [captureNote, setCaptureNote] = useState<string | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);

  const photoMode = photoUrl !== null;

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

  // ── photo upload (testing convenience when no webcam is available) ─────────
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
        setCaptureNote(
          hasFullBody(landmarks, threshold)
            ? "Pose captured from photo."
            : "Pose captured from photo — full body not visible, results may be less stable."
        );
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
      const dataUrl = renderControlImagePng(landmarks, aspect);
      onCapture(dataUrl);
      setCaptureNote(
        hasFullBody(landmarks)
          ? "Pose captured."
          : "Pose captured — note: full body was not visible, results may be less stable."
      );
    } catch {
      setCaptureNote("Could not export the skeleton image. Please try again.");
    }
  }, [onCapture]);

  const cameraOn = camera === "on";
  const canCapture = !photoMode && cameraOn && detector === "ready" && poseInFrame;

  // ── status line ────────────────────────────────────────────────────────────
  let statusText = "Camera is off. Enable it — or upload a photo — to get a pose.";
  let statusTone: "neutral" | "ok" | "warn" | "err" = "neutral";
  if (photoBusy) {
    statusText = "Analyzing photo…";
  } else if (photoMode) {
    statusText = "Photo mode — pose is extracted from the uploaded image.";
    statusTone = latestLandmarksRef.current ? "ok" : "warn";
  } else if (camera === "starting") {
    statusText = "Requesting camera permission…";
  } else if (camera === "denied") {
    statusText =
      "Camera permission was denied. Allow camera access in your browser settings, then try again.";
    statusTone = "err";
  } else if (camera === "error") {
    statusText =
      "Could not start the camera (none found, or another app is using it). You can upload a photo instead.";
    statusTone = "err";
  } else if (cameraOn && detector === "loading") {
    statusText = "Loading pose detection model…";
  } else if (cameraOn && detector === "unavailable") {
    statusText =
      "Pose detection is unavailable in this browser (model failed to load). Try Chrome or Edge on desktop.";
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

  const toneClass = {
    neutral: "text-neutral-500",
    ok: "text-emerald-400",
    warn: "text-amber-400",
    err: "text-rose-400",
  }[statusTone];

  const mirrorClass = photoMode ? "" : " -scale-x-100";
  const fitClass = photoMode ? "object-contain" : "object-cover";

  return (
    <section className="hud-frame flex flex-col gap-5 border border-neutral-800/80 bg-neutral-950/60 p-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="font-mono text-[11px] uppercase tracking-[0.25em] text-cyan-400">
            01 / Capture
          </span>
          <span className="font-mono text-[11px] uppercase tracking-[0.15em] text-neutral-600">
            acquire pose signal
          </span>
        </div>
        {hasCaptured && (
          <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.15em] text-emerald-400">
            skeleton locked
          </span>
        )}
      </div>

      <div className="relative aspect-video w-full overflow-hidden border border-neutral-800 bg-black">
        {/* Live preview and overlay are mirrored so movement feels natural.
            Photo mode is not mirrored. The exported control image is never mirrored. */}
        <video
          ref={videoRef}
          playsInline
          muted
          className={`absolute inset-0 h-full w-full ${fitClass}${mirrorClass}${photoMode ? " hidden" : ""}`}
        />
        {photoMode && (
          /* eslint-disable-next-line @next/next/no-img-element -- local object URL preview */
          <img
            src={photoUrl}
            alt="Uploaded pose reference"
            className="absolute inset-0 h-full w-full object-contain"
          />
        )}
        <canvas
          ref={overlayRef}
          className={`absolute inset-0 h-full w-full ${fitClass}${mirrorClass}`}
        />
        {!cameraOn && !photoMode && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-neutral-950/85">
            <p className="max-w-xs text-center text-sm text-neutral-400">
              Webcam preview with a live skeleton overlay will appear here.
            </p>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={enableCamera}
                disabled={camera === "starting" || photoBusy}
                className="bg-cyan-400 px-5 py-2.5 font-mono text-xs uppercase tracking-[0.15em] text-neutral-950 transition hover:bg-cyan-300 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {camera === "starting" ? "Starting…" : "Enable camera"}
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={photoBusy}
                className="border border-neutral-700 bg-neutral-900/80 px-5 py-2.5 font-mono text-xs uppercase tracking-[0.15em] text-neutral-300 transition hover:border-cyan-500/60 hover:text-cyan-300 disabled:opacity-50"
              >
                {photoBusy ? "Analyzing…" : "Upload a photo"}
              </button>
            </div>
            <p className="font-mono text-[10px] uppercase tracking-[0.15em] text-neutral-600">
              no webcam? a photo of a person works
            </p>
          </div>
        )}
      </div>

      <p className={`font-mono text-xs tracking-wide ${toneClass}`} role="status">
        ▸ {statusText}
      </p>

      <div className="flex flex-wrap items-center gap-3 border-t border-neutral-800/60 pt-4">
        <button
          type="button"
          onClick={capturePose}
          disabled={!canCapture}
          className="bg-neutral-100 px-5 py-2.5 font-mono text-xs uppercase tracking-[0.15em] text-neutral-950 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-40"
        >
          Capture pose
        </button>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={photoBusy}
          className="border border-neutral-700 bg-neutral-900/80 px-5 py-2.5 font-mono text-xs uppercase tracking-[0.15em] text-neutral-300 transition hover:border-cyan-500/60 hover:text-cyan-300 disabled:opacity-50"
        >
          {photoMode ? "Upload another photo" : "Upload a photo"}
        </button>
        {photoMode && (
          <button
            type="button"
            onClick={clearPhoto}
            className="font-mono text-[11px] uppercase tracking-[0.15em] text-neutral-500 underline-offset-4 hover:text-neutral-300 hover:underline"
          >
            Clear photo
          </button>
        )}
        {captureNote && (
          <span className="text-xs text-neutral-400">{captureNote}</span>
        )}
        {hasCaptured && (
          <button
            type="button"
            onClick={onContinue}
            className="glow-pulse ml-auto bg-cyan-400 px-6 py-2.5 font-mono text-xs uppercase tracking-[0.15em] text-neutral-950 transition hover:bg-cyan-300"
          >
            Continue ▸ 02 Direct
          </button>
        )}
      </div>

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
    </section>
  );
}
