// Colour silhouettes for video (test version, short clips only).
//
// The photo version (MobileSAM) takes 2–3 s a person, far too slow for 30
// frames a second. Here each frame uses Google's selfie multiclass segmenter
// (MediaPipe, Apache-2.0; ~30 ms on a phone) on a square crop around each
// person, below the head the tracker already follows. Everyone whose head is
// in the crop is a seed, and each person pixel goes to the nearest seed, so
// people standing close get their own colour and kept people stay clear.
import { ImageSegmenter, PoseLandmarker } from '@mediapipe/tasks-vision'
import type { FaceBox } from '../engine/renderer'
import { getFileset } from '../face/detector'
import { PASTELS } from '../photo/masks'
import { regionAt, type Region, type Track } from './tracker'

const MODEL_PATH = '/models/selfie_multiclass_256x256.tflite'
// Whole-body poses with a mask per person (Google MediaPipe, Apache-2.0):
// trained on full bodies, so legs are covered, and each person comes with
// their own mask. The selfie model above is the fallback for anyone it misses.
const POSE_PATH = '/models/pose_landmarker_full.task'
// The pose model looks at a small picture anyway; its masks come back at this size.
const POSE_EDGE = 960
const SIZE = 256

let segmenterPromise: Promise<ImageSegmenter | null> | null = null

function getSegmenter(): Promise<ImageSegmenter | null> {
  segmenterPromise ??= (async () => {
    try {
      return await ImageSegmenter.createFromOptions(await getFileset(), {
        baseOptions: { modelAssetPath: MODEL_PATH },
        runningMode: 'IMAGE',
        // Confidence (0..1) rather than yes/no per pixel: scaled up, it gives
        // smooth edges instead of the 256-grid staircase.
        outputCategoryMask: false,
        outputConfidenceMasks: true,
      })
    } catch (err) {
      console.warn('Video silhouettes unavailable:', err)
      return null
    }
  })()
  return segmenterPromise
}

let posePromise: Promise<PoseLandmarker | null> | null = null

function getPose(): Promise<PoseLandmarker | null> {
  posePromise ??= (async () => {
    try {
      return await PoseLandmarker.createFromOptions(await getFileset(), {
        baseOptions: { modelAssetPath: POSE_PATH },
        runningMode: 'IMAGE',
        numPoses: 6,
        // Low bars: people half out of frame (walking in or out) score low,
        // and an uncovered person is the worse mistake here.
        minPoseDetectionConfidence: 0.25,
        minPosePresenceConfidence: 0.25,
        outputSegmentationMasks: true,
      })
    } catch (err) {
      console.warn('Pose masks unavailable:', err)
      return null
    }
  })()
  return posePromise
}

const small = document.createElement('canvas')
const poseMask = document.createElement('canvas')

/**
 * Paints people found by the pose model; returns the people (from `people`)
 * it took care of, so the caller can fall back for the rest. Someone the pose
 * model finds who matches no one listed is painted too: new people walking in
 * before the tracker has them should not show uncovered.
 */
async function paintPoses(ctx: CanvasRenderingContext2D, people: SilhouettePerson[]): Promise<Set<SilhouettePerson>> {
  const done = new Set<SilhouettePerson>()
  const pose = await getPose()
  if (!pose) return done
  const W = ctx.canvas.width
  const H = ctx.canvas.height
  const k = Math.min(1, POSE_EDGE / Math.max(W, H))
  small.width = Math.round(W * k)
  small.height = Math.round(H * k)
  small.getContext('2d')!.drawImage(ctx.canvas, 0, 0, small.width, small.height)
  const result = pose.detect(small)
  const masks = result.segmentationMasks ?? []
  result.landmarks.forEach((marks, i) => {
    const mask = masks[i]
    if (!mask) return
    // The head: nose (0) and ears (7, 8), in frame 0..1 coords.
    const headPts = [marks[0], marks[7], marks[8]].filter((m) => m && (m.visibility ?? 1) > 0.3)
    const hx = headPts.length ? headPts.reduce((a, m) => a + m.x, 0) / headPts.length : marks[0].x
    const hy = headPts.length ? headPts.reduce((a, m) => a + m.y, 0) / headPts.length : marks[0].y
    // Whose head is this? Nearest listed head within a couple of head widths.
    let match: SilhouettePerson | null = null
    let best = Infinity
    for (const p of people) {
      const cx = p.head.x + p.head.width / 2
      const cy = p.head.y + p.head.height / 2
      const d = Math.hypot((hx - cx) / p.head.width, ((hy - cy) / p.head.height) * 0.7)
      if (d < 2.5 && d < best) {
        best = d
        match = p
      }
    }
    if (match) done.add(match)
    const color = match ? match.color : PASTELS[(i + 3) % PASTELS.length]
    if (!color) return // kept: leave them clear
    const conf = mask.getAsFloat32Array()
    const mw = mask.width
    const mh = mask.height
    poseMask.width = mw
    poseMask.height = mh
    const pctx = poseMask.getContext('2d')!
    const img = pctx.createImageData(mw, mh)
    for (let j = 0; j < conf.length; j++) {
      const v = conf[j]
      if (v < 0.25) continue
      img.data[j * 4] = img.data[j * 4 + 1] = img.data[j * 4 + 2] = 255
      img.data[j * 4 + 3] = Math.round(255 * Math.min(1, (v - 0.25) / 0.4))
    }
    pctx.putImageData(img, 0, 0)
    pctx.globalCompositeOperation = 'source-in'
    pctx.fillStyle = color
    pctx.fillRect(0, 0, mw, mh)
    pctx.globalCompositeOperation = 'source-over'
    ctx.imageSmoothingEnabled = true
    ctx.drawImage(poseMask, 0, 0, W, H)
  })
  for (const m of masks) m.close()
  return done
}

/** Loads the model ahead of time; false if it cannot load. */
export async function silhouettesReady(): Promise<boolean> {
  const [seg, pose] = await Promise.all([getSegmenter(), getPose()])
  return seg !== null || pose !== null
}

export interface SilhouettePerson {
  /** Head or face box this frame (0..1 coords). */
  head: FaceBox
  /** Colour to paint, or null for someone kept (their pixels stay clear). */
  color: string | null
}

const crop = document.createElement('canvas')
crop.width = crop.height = SIZE
const cropCtx = crop.getContext('2d', { willReadFrequently: true })!
const maskCanvas = document.createElement('canvas')
maskCanvas.width = maskCanvas.height = SIZE
const maskCtx = maskCanvas.getContext('2d')!
const tint = document.createElement('canvas')

/** A square around where the body probably is, below the head (0..1 coords of a W×H frame). */
function bodySquare(head: FaceBox, W: number, H: number): { x: number; y: number; side: number } {
  // A standing person is about 7–8 head heights; take room for that.
  const hw = head.width * W
  const hh = head.height * H
  const side = Math.min(Math.max(W, H), Math.max(hh * 8, hw * 5))
  const cx = (head.x + head.width / 2) * W
  const top = head.y * H - hh * 1.0
  return { x: cx - side / 2, y: top, side }
}

/** Paints every person in `people` that has a colour, on a frame already drawn into ctx. */
export async function paintSilhouettes(ctx: CanvasRenderingContext2D, people: SilhouettePerson[]): Promise<void> {
  // Whole bodies from the pose model first; the crop method below only for
  // people it did not find (far away, mostly hidden).
  const posed = await paintPoses(ctx, people)
  const seg = await getSegmenter()
  if (!seg) return
  const W = ctx.canvas.width
  const H = ctx.canvas.height
  for (const person of people) {
    if (!person.color || posed.has(person)) continue
    const sq = bodySquare(person.head, W, H)
    // The crop may run past the frame; the part outside stays black (background).
    cropCtx.fillStyle = '#000'
    cropCtx.fillRect(0, 0, SIZE, SIZE)
    cropCtx.drawImage(ctx.canvas, sq.x, sq.y, sq.side, sq.side, 0, 0, SIZE, SIZE)
    const result = seg.segment(crop)
    // Channel 0 is background; a person is everything else.
    const background = result.confidenceMasks?.[0]
    if (!background) {
      result.close()
      continue
    }
    const bg = background.getAsFloat32Array()

    // Seeds: everyone whose head centre falls in this crop, in crop pixels.
    const toCrop = (b: FaceBox) => ({
      x: (((b.x + b.width / 2) * W - sq.x) / sq.side) * SIZE,
      y: (((b.y + b.height / 2) * H - sq.y) / sq.side) * SIZE,
      w: Math.max(1, ((b.width * W) / sq.side) * SIZE),
    })
    const me = toCrop(person.head)
    const seeds = people.map((p) => ({ p, c: toCrop(p.head) })).filter(({ c }) => c.x >= 0 && c.x < SIZE && c.y >= -SIZE * 0.1 && c.y < SIZE)

    const img = maskCtx.createImageData(SIZE, SIZE)
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        const i = y * SIZE + x
        const sure = 1 - bg[i]
        if (sure < 0.25) continue
        // Closest head, sideways mostly (a body hangs below its head), in
        // head widths so near and far people compare fairly.
        let best = seeds[0]
        let bestD = Infinity
        for (const s of seeds) {
          const dx = (x - s.c.x) / s.c.w
          const dy = Math.max(0, s.c.y - y) / s.c.w // above a head counts; below does not
          const d = dx * dx + dy * dy * 4
          if (d < bestD) {
            bestD = d
            best = s
          }
        }
        // Only this person's pixels, and not too far out to the side.
        if (best?.p !== person || Math.abs(x - me.x) > me.w * 3) continue
        // Soft edge: fully opaque from 65% sure, fading out to 25%.
        img.data[i * 4 + 3] = Math.round(255 * Math.min(1, (sure - 0.25) / 0.4))
      }
    }
    result.close()
    maskCtx.putImageData(img, 0, 0)

    // Colour it and put it back over the frame, scaled up smoothly.
    const side = Math.max(1, Math.round(sq.side))
    if (tint.width !== side) tint.width = tint.height = side
    const t = tint.getContext('2d')!
    t.globalCompositeOperation = 'source-over'
    t.clearRect(0, 0, side, side)
    t.imageSmoothingEnabled = true
    t.drawImage(maskCanvas, 0, 0, side, side)
    t.globalCompositeOperation = 'source-in'
    t.fillStyle = person.color
    t.fillRect(0, 0, side, side)
    ctx.drawImage(tint, sq.x, sq.y)
  }
}

/** Everyone on screen at `time` as silhouette people: hidden ones get their colour. */
export function peopleAt(hidden: Track[], kept: Track[], time: number): SilhouettePerson[] {
  const out: SilhouettePerson[] = []
  for (const t of hidden) {
    // Just before a track starts or after it ends, the person is usually
    // walking in or out at the frame edge, too cut off for the models to
    // pick up alone: use where they were first or last seen.
    const r = regionAt(t, time) ?? nearEnd(t, time)
    if (r) out.push({ head: r.face, color: PASTELS[t.id % PASTELS.length] })
  }
  for (const t of kept) {
    const r = regionAt(t, time)
    if (r) out.push({ head: r.face, color: null })
  }
  return out
}

// How far before a track starts, or after it ends, silhouettes still look for the person.
const EDGE_HOLD = 0.6

function nearEnd(t: Track, time: number): Region | null {
  if (t.points.length === 0) return null
  const first = t.points[0]
  const last = t.points[t.points.length - 1]
  const start = Math.max(first.time, t.trimStart ?? -Infinity)
  const end = Math.min(last.time, t.trimEnd ?? Infinity)
  if (time < start && start - time <= EDGE_HOLD && t.trimStart === undefined) return first.region
  if (time > end && time - end <= EDGE_HOLD && t.trimEnd === undefined) return last.region
  return null
}
