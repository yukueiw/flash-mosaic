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
const small = document.createElement('canvas')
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

/** One person's shape this frame: a white mask and where it goes, in frame pixels. */
interface Shape {
  mask: HTMLCanvasElement
  x: number
  y: number
  w: number
  h: number
  /** Head centre, 0..1 frame coords: who this is, frame to frame. */
  hx: number
  hy: number
}

/** A white-on-clear canvas cut to where `alpha` (0..255 per pixel, w×h) is set; null if empty. */
function cutMask(alpha: Uint8ClampedArray, w: number, h: number): { canvas: HTMLCanvasElement; x: number; y: number; w: number; h: number } | null {
  let x1 = w
  let y1 = h
  let x2 = -1
  let y2 = -1
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!alpha[y * w + x]) continue
      if (x < x1) x1 = x
      if (x > x2) x2 = x
      if (y < y1) y1 = y
      if (y > y2) y2 = y
    }
  }
  if (x2 < 0) return null
  const cw = x2 - x1 + 1
  const ch = y2 - y1 + 1
  const c = document.createElement('canvas')
  c.width = cw
  c.height = ch
  const cctx = c.getContext('2d')!
  const img = cctx.createImageData(cw, ch)
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const a = alpha[(y + y1) * w + x + x1]
      if (!a) continue
      const i = (y * cw + x) * 4
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 255
      img.data[i + 3] = a
    }
  }
  cctx.putImageData(img, 0, 0)
  return { canvas: c, x: x1, y: y1, w: cw, h: ch }
}

// Soft edge: fully opaque from 65% sure, fading out to 25%.
const edgeAlpha = (sure: number) => (sure < 0.25 ? 0 : Math.round(255 * Math.min(1, (sure - 0.25) / 0.4)))

/**
 * Shapes of people the pose model finds. Each is matched to a listed person
 * by head; matched kept people are skipped, and the listed people it covered
 * are added to `covered`. People it finds that match no one are included
 * too: someone walking in before the tracker has them must not show.
 */
async function poseShapes(frame: HTMLCanvasElement, people: SilhouettePerson[], covered: Set<SilhouettePerson>): Promise<Shape[]> {
  const pose = await getPose()
  if (!pose) return []
  const W = frame.width
  const H = frame.height
  const k = Math.min(1, POSE_EDGE / Math.max(W, H))
  small.width = Math.round(W * k)
  small.height = Math.round(H * k)
  small.getContext('2d')!.drawImage(frame, 0, 0, small.width, small.height)
  const result = pose.detect(small)
  const masks = result.segmentationMasks ?? []
  const shapes: Shape[] = []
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
    if (match) covered.add(match)
    if (match && !match.color) return // kept: leave them clear
    const conf = mask.getAsFloat32Array()
    const alpha = new Uint8ClampedArray(conf.length)
    for (let j = 0; j < conf.length; j++) alpha[j] = edgeAlpha(conf[j])
    const cut = cutMask(alpha, mask.width, mask.height)
    if (!cut) return
    const sx = W / mask.width
    const sy = H / mask.height
    shapes.push({ mask: cut.canvas, x: cut.x * sx, y: cut.y * sy, w: cut.w * sx, h: cut.h * sy, hx, hy })
  })
  for (const m of masks) m.close()
  return shapes
}

/** Shape of one listed person from a crop below their head (for people the pose model missed). */
async function cropShape(frame: HTMLCanvasElement, person: SilhouettePerson, people: SilhouettePerson[]): Promise<Shape | null> {
  const seg = await getSegmenter()
  if (!seg) return null
  const W = frame.width
  const H = frame.height
  const sq = bodySquare(person.head, W, H)
  // The crop may run past the frame; the part outside stays black (background).
  cropCtx.fillStyle = '#000'
  cropCtx.fillRect(0, 0, SIZE, SIZE)
  cropCtx.drawImage(frame, sq.x, sq.y, sq.side, sq.side, 0, 0, SIZE, SIZE)
  const result = seg.segment(crop)
  // Channel 0 is background; a person is everything else.
  const background = result.confidenceMasks?.[0]
  if (!background) {
    result.close()
    return null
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
  const alpha = new Uint8ClampedArray(SIZE * SIZE)
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const i = y * SIZE + x
      const a = edgeAlpha(1 - bg[i])
      if (!a) continue
      // Closest head, sideways mostly (a body hangs below its head), in head
      // widths so near and far people compare fairly.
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
      // Only this person's pixels, within a generous reach (they may be
      // walking away from where their head was last seen).
      if (best?.p !== person || Math.abs(x - me.x) > me.w * 6) continue
      alpha[i] = a
    }
  }
  result.close()
  const cut = cutMask(alpha, SIZE, SIZE)
  if (!cut) return null
  const k = sq.side / SIZE
  return {
    mask: cut.canvas,
    x: sq.x + cut.x * k,
    y: sq.y + cut.y * k,
    w: cut.w * k,
    h: cut.h * k,
    hx: person.head.x + person.head.width / 2,
    hy: person.head.y + person.head.height / 2,
  }
}

function drawShape(ctx: CanvasRenderingContext2D, shape: Shape, color: string, dx = 0, dy = 0) {
  const w = Math.max(1, Math.round(shape.w))
  const h = Math.max(1, Math.round(shape.h))
  if (tint.width < w || tint.height < h) {
    tint.width = Math.max(tint.width, w)
    tint.height = Math.max(tint.height, h)
  }
  const t = tint.getContext('2d')!
  t.globalCompositeOperation = 'source-over'
  t.clearRect(0, 0, w, h)
  t.imageSmoothingEnabled = true
  t.drawImage(shape.mask, 0, 0, w, h)
  t.globalCompositeOperation = 'source-in'
  t.fillStyle = color
  t.fillRect(0, 0, w, h)
  ctx.drawImage(tint, 0, 0, w, h, shape.x + dx, shape.y + dy, w, h)
}

// Someone last seen this close to a side, moving out, keeps being covered
// for this long after the models lose them (half out of frame).
const EXIT_HOLD = 0.4
const EDGE_ZONE = 0.18
// How long someone not seen (behind another person) keeps their colour.
const REMEMBER = 1.0
const isLeaving = (id: { hx: number; vx: number }) => (id.hx < EDGE_ZONE && id.vx < 0) || (id.hx > 1 - EDGE_ZONE && id.vx > 0)

interface Identity {
  color: string
  hx: number
  hy: number
  vx: number
  vy: number
  time: number
  shape: Shape
  /** Average colour of their clothes and skin, to tell people apart after crossing. */
  rgb: [number, number, number]
  /** Their fullest shape lately, carried out of frame when they walk off the edge. */
  full: { shape: Shape; time: number; hx: number }
}

const swatch = document.createElement('canvas')
swatch.width = swatch.height = 24

/** Average colour of the frame under a shape (read before anything is painted). */
function shapeColor(frame: HTMLCanvasElement, s: Shape): [number, number, number] {
  const c = swatch.getContext('2d', { willReadFrequently: true })!
  c.globalCompositeOperation = 'source-over'
  c.clearRect(0, 0, 24, 24)
  c.drawImage(frame, s.x, s.y, s.w, s.h, 0, 0, 24, 24)
  c.globalCompositeOperation = 'destination-in'
  c.drawImage(s.mask, 0, 0, 24, 24)
  const d = c.getImageData(0, 0, 24, 24).data
  let r = 0
  let g = 0
  let b = 0
  let n = 0
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 200) continue
    r += d[i]
    g += d[i + 1]
    b += d[i + 2]
    n++
  }
  return n ? [r / n, g / n, b / n] : [128, 128, 128]
}

const colorGap = (a: [number, number, number], b: [number, number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / 441

/** Overlap of two boxes over the smaller one, 0..1. */
function overlap(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  if (w <= 0 || h <= 0) return 0
  return (w * h) / Math.max(1, Math.min(a.w * a.h, b.w * b.h))
}

/**
 * Paints silhouettes frame after frame. Keeps each person's colour while they
 * move: a shape goes to the person whose body it overlaps where they were
 * heading and whose clothes are the same colour (not tracker ids, which can
 * change after two people cross). Someone hidden behind another is remembered
 * for a second; someone walking off the edge keeps being covered by their
 * fullest recent shape until they are gone.
 */
export class SilhouettePainter {
  private ids: Identity[] = []

  async paint(ctx: CanvasRenderingContext2D, people: SilhouettePerson[], time: number): Promise<void> {
    const frame = ctx.canvas
    const W = frame.width
    const H = frame.height
    const covered = new Set<SilhouettePerson>()
    // Whole bodies from the pose model first; the crop method only for listed
    // people it did not find (far away, mostly hidden).
    const shapes = await poseShapes(frame, people, covered)
    const inShape = (p: SilhouettePerson) => {
      const x = (p.head.x + p.head.width / 2) * W
      const y = (p.head.y + p.head.height / 2) * H
      return shapes.some((s) => x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h)
    }
    for (const p of people) {
      // Someone whose head is inside a body the pose model found is behind or
      // beside that person: the crop method would only cut stripes across
      // them, so leave it to the pose shapes.
      if (!p.color || covered.has(p) || inShape(p)) continue
      const s = await cropShape(frame, p, people)
      if (s) shapes.push(s)
    }
    // Clothes colour of each shape, from the frame before any paint.
    const rgbs = new Map(shapes.map((s) => [s, shapeColor(frame, s)]))

    // Score every shape against every remembered person; best pairs first.
    const pairs: { s: Shape; id: Identity; cost: number }[] = []
    for (const s of shapes) {
      const rgb = rgbs.get(s)!
      for (const id of this.ids) {
        const dt = time - id.time
        const moved = { x: id.shape.x + id.vx * dt * W, y: id.shape.y + id.vy * dt * H, w: id.shape.w, h: id.shape.h }
        const ov = overlap(s, moved)
        const gap = colorGap(rgb, id.rgb)
        const near = Math.abs(s.hx - (id.hx + id.vx * dt)) < 0.35
        // Seen last frame: a big overlap is the same person even if the colour
        // under the shape shifted (half in frame, or two people merged while
        // crossing). Unseen for a while (behind someone): clothes must match
        // and be nearby.
        const fresh = dt < 0.1
        const ok = fresh ? ov > 0.5 || (ov > 0.25 && gap < 0.3) : near && gap < 0.18
        if (ok) pairs.push({ s, id, cost: gap * 2 + (1 - ov) })
      }
    }
    pairs.sort((a, b) => a.cost - b.cost)
    const placed = new Map<Shape, Identity>()
    const free = new Set(this.ids)
    for (const { s, id } of pairs) {
      if (placed.has(s) || !free.has(id)) continue
      placed.set(s, id)
      free.delete(id)
    }

    const used = new Set(this.ids.filter((id) => time - id.time < REMEMBER).map((id) => id.color))
    const next: Identity[] = []
    for (const s of shapes) {
      const old = placed.get(s)
      let color = old?.color
      if (!color) {
        color = PASTELS.find((c) => !used.has(c)) ?? PASTELS[next.length % PASTELS.length]
        used.add(color)
      }
      const rgb = rgbs.get(s)!
      const dt = old ? Math.max(1e-3, time - old.time) : 0
      // Velocity, smoothed, for matching and for exits.
      const vx = old ? old.vx * 0.6 + ((s.hx - old.hx) / dt) * 0.4 : 0
      const vy = old ? old.vy * 0.6 + ((s.hy - old.hy) / dt) * 0.4 : 0
      const mix = (a: [number, number, number]): [number, number, number] => [a[0] * 0.8 + rgb[0] * 0.2, a[1] * 0.8 + rgb[1] * 0.2, a[2] * 0.8 + rgb[2] * 0.2]
      // Keep the fullest shape of the last 0.6 s.
      const area = s.w * s.h
      const full =
        old && time - old.full.time < 0.6 && old.full.shape.w * old.full.shape.h > area ? old.full : { shape: s, time, hx: s.hx }
      // Learn their colours only from shapes that look like them: not from a
      // sliver at the edge or two people merged while crossing.
      const learn = !old || colorGap(rgb, old.rgb) < 0.3
      const id: Identity = { color, hx: s.hx, hy: s.hy, vx, vy, time, shape: s, rgb: old ? (learn ? mix(old.rgb) : old.rgb) : rgb, full }
      next.push(id)
      // Walking out with less of them found than lately: carry the fuller
      // shape along too, so what the models lost stays covered.
      if (old && isLeaving(id) && area < full.shape.w * full.shape.h * 0.8) {
        drawShape(ctx, full.shape, color, vx * (time - full.time) * W, vy * (time - full.time) * H)
      }
      drawShape(ctx, s, color)
    }

    for (const id of free) {
      const dt = time - id.time
      if (dt <= 0) continue
      // Lost near a side while moving out: keep covering them, carried along.
      if (dt <= EXIT_HOLD && isLeaving(id)) {
        const ft = time - id.full.time
        drawShape(ctx, id.full.shape, id.color, id.vx * ft * W, id.vy * ft * H)
      }
      // Hidden behind someone for a moment: remember them (not drawn), so
      // they get their own colour back when they come out.
      if (dt <= REMEMBER) next.push(id)
    }
    this.ids = next
  }
}

/** Paints one frame on its own (the paused preview): no memory between frames. */
export async function paintSilhouettes(ctx: CanvasRenderingContext2D, people: SilhouettePerson[]): Promise<void> {
  await new SilhouettePainter().paint(ctx, people, 0)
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
