/**
 * Skeleton drawing utilities for MediaPipe Pose (33-landmark topology).
 *
 * Two consumers:
 *  - the live overlay on top of the webcam preview
 *  - the exported 512×512 OpenPose-format control image (colored skeleton)
 */

export interface PosePoint {
  x: number;
  y: number;
  visibility?: number;
}

/** Landmark index pairs for the MediaPipe Pose 33-point topology. */
export const POSE_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  // face
  [0, 1], [1, 2], [2, 3], [3, 7], [0, 4], [4, 5], [5, 6], [6, 8], [9, 10],
  // shoulders + arms
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
  // hands
  [15, 17], [15, 19], [15, 21], [17, 19],
  [16, 18], [16, 20], [16, 22], [18, 20],
  // torso
  [11, 23], [12, 24], [23, 24],
  // legs
  [23, 25], [25, 27], [24, 26], [26, 28],
  // feet
  [27, 29], [29, 31], [27, 31], [28, 30], [30, 32], [28, 32],
];

/** Default visibility cutoff for live video (tracking gives stable scores). */
export const DEFAULT_VISIBILITY_THRESHOLD = 0.5;
/** Looser cutoff for static photos, where visibility scores run lower. */
export const PHOTO_VISIBILITY_THRESHOLD = 0.3;

/** Landmarks that must be visible for us to consider the full body in frame. */
const CORE_BODY_LANDMARKS = [11, 12, 23, 24, 25, 26, 27, 28];

function isVisible(
  p: PosePoint | undefined,
  threshold: number
): p is PosePoint {
  return !!p && (p.visibility ?? 1) > threshold;
}

/** True when shoulders, hips, knees and ankles are all confidently visible. */
export function hasFullBody(
  landmarks: PosePoint[],
  threshold: number = DEFAULT_VISIBILITY_THRESHOLD
): boolean {
  return CORE_BODY_LANDMARKS.every((i) => isVisible(landmarks[i], threshold));
}

/** True when at least a torso is confidently visible (enough to capture). */
export function hasAnyPose(
  landmarks: PosePoint[],
  threshold: number = DEFAULT_VISIBILITY_THRESHOLD
): boolean {
  return [11, 12, 23, 24].every((i) => isVisible(landmarks[i], threshold));
}

/**
 * Draw the live overlay skeleton onto a canvas that matches the video size.
 * Coordinates are MediaPipe-normalized (0..1 relative to the video frame).
 */
export function drawOverlay(
  ctx: CanvasRenderingContext2D,
  landmarks: PosePoint[],
  width: number,
  height: number,
  threshold: number = DEFAULT_VISIBILITY_THRESHOLD
): void {
  ctx.clearRect(0, 0, width, height);
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  ctx.strokeStyle = "rgba(34, 211, 238, 0.9)"; // cyan-400
  ctx.shadowColor = "rgba(34, 211, 238, 0.6)";
  ctx.shadowBlur = 6;

  for (const [a, b] of POSE_CONNECTIONS) {
    const pa = landmarks[a];
    const pb = landmarks[b];
    if (!isVisible(pa, threshold) || !isVisible(pb, threshold)) continue;
    ctx.beginPath();
    ctx.moveTo(pa.x * width, pa.y * height);
    ctx.lineTo(pb.x * width, pb.y * height);
    ctx.stroke();
  }

  ctx.shadowBlur = 0;
  ctx.fillStyle = "rgba(255, 255, 255, 0.95)";
  for (const p of landmarks) {
    if (!isVisible(p, threshold)) continue;
    ctx.beginPath();
    ctx.arc(p.x * width, p.y * height, 3.5, 0, Math.PI * 2);
    ctx.fill();
  }
}

export const CONTROL_IMAGE_SIZE = 512;

/**
 * OpenPose COCO-18 topology. Pose ControlNets are trained on OpenPose-style
 * renderings (color-coded limbs on black), so the exported control image
 * must use this format — a plain white-line skeleton is out-of-distribution
 * and gets ignored by most models.
 *
 * COCO-18 keypoint order:
 * 0 nose, 1 neck, 2 R-shoulder, 3 R-elbow, 4 R-wrist, 5 L-shoulder,
 * 6 L-elbow, 7 L-wrist, 8 R-hip, 9 R-knee, 10 R-ankle, 11 L-hip,
 * 12 L-knee, 13 L-ankle, 14 R-eye, 15 L-eye, 16 R-ear, 17 L-ear
 */
const OPENPOSE_COLORS: ReadonlyArray<readonly [number, number, number]> = [
  [255, 0, 0], [255, 85, 0], [255, 170, 0], [255, 255, 0], [170, 255, 0],
  [85, 255, 0], [0, 255, 0], [0, 255, 85], [0, 255, 170], [0, 255, 255],
  [0, 170, 255], [0, 85, 255], [0, 0, 255], [85, 0, 255], [170, 0, 255],
  [255, 0, 255], [255, 0, 170], [255, 0, 85],
];

/** Limb pairs in OpenPose drawing order (0-indexed into COCO-18). */
const OPENPOSE_LIMBS: ReadonlyArray<readonly [number, number]> = [
  [1, 2], [1, 5], [2, 3], [3, 4], [5, 6], [6, 7], [1, 8], [8, 9], [9, 10],
  [1, 11], [11, 12], [12, 13], [1, 0], [0, 14], [14, 16], [0, 15], [15, 17],
];

/** MediaPipe landmark index for each COCO-18 keypoint (neck is synthesized). */
const MEDIAPIPE_TO_COCO: ReadonlyArray<number | null> = [
  0,    // nose
  null, // neck — midpoint of MediaPipe shoulders 11/12
  12, 14, 16, // right shoulder/elbow/wrist
  11, 13, 15, // left shoulder/elbow/wrist
  24, 26, 28, // right hip/knee/ankle
  23, 25, 27, // left hip/knee/ankle
  5,    // right eye
  2,    // left eye
  8,    // right ear
  7,    // left ear
];

interface CocoPoint {
  x: number;
  y: number;
  v: number;
}

function toCocoPoints(landmarks: PosePoint[]): Array<CocoPoint | null> {
  return MEDIAPIPE_TO_COCO.map((mpIndex, cocoIndex) => {
    if (mpIndex !== null) {
      const p = landmarks[mpIndex];
      if (!p) return null;
      return { x: p.x, y: p.y, v: p.visibility ?? 1 };
    }
    // Neck (coco 1): midpoint of the shoulders.
    void cocoIndex;
    const ls = landmarks[11];
    const rs = landmarks[12];
    if (!ls || !rs) return null;
    return {
      x: (ls.x + rs.x) / 2,
      y: (ls.y + rs.y) / 2,
      v: Math.min(ls.visibility ?? 1, rs.visibility ?? 1),
    };
  });
}

/**
 * Render captured landmarks into a fixed 512×512 OpenPose-format control
 * image (color-coded limbs and joints on a black background) and return it
 * as a PNG data URL.
 *
 * The source frame's aspect ratio is preserved (letterboxed) so the pose is
 * not distorted when the source is not square.
 *
 * `mirror`: MediaPipe detects landmarks on the raw, unmirrored camera frame,
 * but the live webcam preview is shown horizontally flipped (CSS) so it
 * feels like a natural mirror. Pass `true` for the live-capture path so the
 * exported skeleton's left/right matches what the user actually saw of
 * themselves on screen — without it, the generated pose comes out
 * mirror-flipped relative to the on-screen preview. Uploaded photos are
 * never mirrored on screen, so that path should leave this `false`.
 */
export function renderControlImagePng(
  landmarks: PosePoint[],
  videoAspect: number,
  threshold: number = DEFAULT_VISIBILITY_THRESHOLD,
  mirror: boolean = false
): string {
  const size = CONTROL_IMAGE_SIZE;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  // Opaque backing store — the control image never needs transparency.
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) {
    throw new Error("Canvas 2D context unavailable");
  }

  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, size, size);

  // Aspect-preserving mapping of normalized coordinates into the square.
  let drawW = size;
  let drawH = size;
  let offX = 0;
  let offY = 0;
  if (Number.isFinite(videoAspect) && videoAspect > 0) {
    if (videoAspect > 1) {
      drawH = size / videoAspect;
      offY = (size - drawH) / 2;
    } else if (videoAspect < 1) {
      drawW = size * videoAspect;
      offX = (size - drawW) / 2;
    }
  }

  const points = toCocoPoints(landmarks);
  const px = (p: CocoPoint) => offX + (mirror ? 1 - p.x : p.x) * drawW;
  const py = (p: CocoPoint) => offY + p.y * drawH;

  // Limbs: thick round strokes at 60% brightness (matches the reference
  // OpenPose renderer, which fills limb polygons with dimmed colors).
  ctx.lineCap = "round";
  ctx.lineWidth = 8;
  OPENPOSE_LIMBS.forEach(([a, b], i) => {
    const pa = points[a];
    const pb = points[b];
    if (!pa || !pb || pa.v <= threshold || pb.v <= threshold) return;
    const [r, g, bl] = OPENPOSE_COLORS[i];
    ctx.strokeStyle = `rgb(${Math.round(r * 0.6)}, ${Math.round(g * 0.6)}, ${Math.round(bl * 0.6)})`;
    ctx.beginPath();
    ctx.moveTo(px(pa), py(pa));
    ctx.lineTo(px(pb), py(pb));
    ctx.stroke();
  });

  // Joints: full-brightness dots.
  points.forEach((p, i) => {
    if (!p || p.v <= threshold) return;
    const [r, g, bl] = OPENPOSE_COLORS[i];
    ctx.fillStyle = `rgb(${r}, ${g}, ${bl})`;
    ctx.beginPath();
    ctx.arc(px(p), py(p), 5, 0, Math.PI * 2);
    ctx.fill();
  });

  // JPEG, deliberately: browser PNG encoders emit RGBA regardless of the
  // canvas alpha setting, and many ControlNet models hard-code a 3-channel
  // input ("expected ... 3 channels, but got 4"). JPEG is always 3-channel.
  // Quality 0.95 keeps the hard skeleton edges clean enough for conditioning.
  return canvas.toDataURL("image/jpeg", 0.95);
}
