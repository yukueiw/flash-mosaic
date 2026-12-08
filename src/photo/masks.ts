import type { FaceBox } from '../engine/renderer'
import type { DetectedFace } from '../face/detector'
import { headFromPerson } from '../face/people'
import type { Outline } from '../face/segment'
import { pixelate } from '../video/mosaic'

/**
 * The MASK styles: ways to hide people, next to the LIGHT filters. Like
 * filters, each has a number; new ones are added here.
 */
export type MaskStyle = 'none' | 'pixel' | 'silhouette'

export const MASK_STYLES: { id: MaskStyle; name: string; description: string }[] = [
  { id: 'none', name: '無', description: '不處理任何人' },
  { id: 'pixel', name: '像素', description: '路人的臉打上馬賽克' },
  { id: 'silhouette', name: '彩色剪影', description: '路人整個人換成粉彩色塊，主角保留' },
]

// Soft pastels that read as "not a real person" on any background. Each person
// gets the next one, left to right.
export const PASTELS = ['#A9CDF5', '#F5B5D3', '#C8B5F0', '#F7E08A', '#A8E6C1', '#F7C29B']

/** Someone in the photo who can be hidden or kept. */
export interface MaskTarget {
  id: number
  /** Whole body when the people model found them, else the face area. */
  body: FaceBox
  /** The face (found, or estimated from the body). */
  face: FaceBox
  /** True when no face was seen and `face` is a guess from the body box. */
  guessed?: boolean
  /** Added or extended by tapping the photo: where the taps were (0..1 coords). */
  taps?: { x: number; y: number }[]
  /** Added by circling: the loop drawn (0..1 coords); the outline stays inside it. */
  lasso?: { x: number; y: number }[]
  color: string
}

const center = (b: FaceBox) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 })
const clip = (b: FaceBox): FaceBox => {
  const x = Math.max(0, b.x)
  const y = Math.max(0, b.y)
  return { x, y, width: Math.min(1, b.x + b.width) - x, height: Math.min(1, b.y + b.height) - y }
}
const contains = (b: FaceBox, p: { x: number; y: number }) => p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height

/**
 * Everyone in the photo: each person the people model found (with the face
 * nearest their head), plus faces with no person box around them at all
 * (close-ups, where the body is out of frame).
 */
export function buildTargets(
  people: FaceBox[],
  faces: (DetectedFace & { source?: 'auto' | 'manual' })[],
  width: number,
  height: number,
): MaskTarget[] {
  const used = new Set<DetectedFace>()
  const fromPeople = people.map((p) => {
    // The free face whose center is in this person's top half, closest to the head.
    const head = { x: p.x + p.width / 2, y: p.y + p.height * 0.1 }
    const face = faces
      .filter((f) => !used.has(f) && contains({ ...p, height: p.height * 0.5 }, center(f)))
      .sort((a, b) => Math.hypot(center(a).x - head.x, center(a).y - head.y) - Math.hypot(center(b).x - head.x, center(b).y - head.y))[0]
    if (face) used.add(face)
    return { body: p, face: face ?? headFromPerson(p, width, height), guessed: !face }
  })
  // Only faces inside no person box at all; a face inside someone's box is
  // that crowd, not a separate person.
  // A face marked by hand always counts: the user is pointing at a person the
  // people model missed, even when they stand inside someone else's box.
  const lonelyFaces = faces
    .filter((f) => !used.has(f) && (f.source === 'manual' || !people.some((p) => contains(p, center(f)))))
    .map((f) => ({
      // Room for a whole body below the face, in whatever pose; the outline
      // model decides what is actually the person.
      body: clip({ x: f.x - f.width * 1.8, y: f.y - f.height * 0.4, width: f.width * 4.6, height: f.height * 8 }),
      face: f,
    }))
  return [...fromPeople, ...lonelyFaces]
    .sort((a, b) => a.body.x - b.body.x)
    .map((t, i) => ({ ...t, id: i + 1, color: PASTELS[i % PASTELS.length] }))
}

/**
 * The person to keep by default: big and near the middle, as subjects usually
 * are. Judged by the face when there is one, since a body box can be cut off.
 */
export function mainSubject(targets: MaskTarget[]): number | null {
  let best: MaskTarget | null = null
  let bestScore = -Infinity
  // Someone whose face was actually seen beats anyone whose head is a guess.
  const seen = targets.filter((t) => !t.guessed)
  for (const t of seen.length > 0 ? seen : targets) {
    const c = center(t.body)
    const offCenter = Math.hypot(c.x - 0.5, (c.y - 0.5) * 0.5)
    const score = Math.sqrt(t.face.width * t.face.height) * (1 - offCenter)
    if (score > bestScore) {
      best = t
      bestScore = score
    }
  }
  return best?.id ?? null
}

/** The target under a point (0..1 coords), smallest first so people in front win. */
/** The person whose outline is under the point, smallest first; null on empty background. */
export function outlineAt(targets: MaskTarget[], outlines: Map<number, Outline>, x: number, y: number): MaskTarget | null {
  const drawn = targets.filter((t) => {
    const o = outlines.get(t.id)
    return o ? maskCovers(o, x, y) : false
  })
  return drawn.sort((a, b) => a.body.width * a.body.height - b.body.width * b.body.height)[0] ?? null
}

export function targetAt(targets: MaskTarget[], x: number, y: number, outlines?: Map<number, Outline>): MaskTarget | null {
  // With outlines, the person actually drawn under the finger wins: boxes of
  // people who stand close overlap a lot, so a box alone picks the wrong one.
  if (outlines) {
    const drawn = targets.filter((t) => {
      const o = outlines.get(t.id)
      return o ? maskCovers(o, x, y) : false
    })
    if (drawn.length > 0) return drawn.sort((a, b) => a.body.width * a.body.height - b.body.width * b.body.height)[0]
  }
  const hits = targets.filter((t) => x >= t.body.x && x <= t.body.x + t.body.width && y >= t.body.y && y <= t.body.y + t.body.height)
  hits.sort((a, b) => a.body.width * a.body.height - b.body.width * b.body.height)
  return hits[0] ?? null
}

const probe = document.createElement('canvas')

/**
 * True when the outline covers the point (0..1 image coords), with a little
 * slack; with `near` (a fraction of the image width), anywhere within that distance.
 */
export function maskCovers(o: Outline, x: number, y: number, near = 0): boolean {
  const u = (x - o.rect.x) / o.rect.width
  const v = (y - o.rect.y) / o.rect.height
  const r = Math.max(4, Math.round((near / o.rect.width) * o.mask.width))
  const slack = r / o.mask.width
  if (u < -slack || u > 1 + slack || v < -slack || v > 1 + slack) return false
  probe.width = probe.height = r * 2 + 1
  const ctx = probe.getContext('2d', { willReadFrequently: true })!
  ctx.clearRect(0, 0, probe.width, probe.height)
  ctx.drawImage(o.mask, -(u * o.mask.width - r), -(v * o.mask.height - r))
  const data = ctx.getImageData(0, 0, probe.width, probe.height).data
  for (let i = 3; i < data.length; i += 4) if (data[i] > 0) return true
  return false
}

const tint = document.createElement('canvas')
const layer = document.createElement('canvas')

/**
 * Fills one person's outline with a flat color (or, with 'destination-out',
 * cuts it away), grown by a couple of pixels so edges are covered.
 */
export function drawSilhouette(ctx: CanvasRenderingContext2D, outline: Outline, color: string, op: GlobalCompositeOperation = 'source-over') {
  const W = ctx.canvas.width
  const H = ctx.canvas.height
  const rx = Math.round(outline.rect.x * W)
  const ry = Math.round(outline.rect.y * H)
  const rw = Math.max(1, Math.round(outline.rect.width * W))
  const rh = Math.max(1, Math.round(outline.rect.height * H))
  // Grow the scratch canvas only when needed; reallocating per person adds up on phones.
  if (tint.width < rw || tint.height < rh) {
    tint.width = Math.max(tint.width, rw)
    tint.height = Math.max(tint.height, rh)
  }
  const t = tint.getContext('2d')!
  t.globalCompositeOperation = 'source-over'
  t.clearRect(0, 0, rw, rh)
  t.imageSmoothingEnabled = true
  const grow = Math.max(1.5, Math.min(rw, rh) * 0.008)
  for (const [dx, dy] of [[0, 0], [grow, 0], [-grow, 0], [0, grow], [0, -grow]]) t.drawImage(outline.mask, dx, dy, rw, rh)
  t.globalCompositeOperation = 'source-in'
  t.fillStyle = color
  t.fillRect(0, 0, rw, rh)
  ctx.globalCompositeOperation = op
  ctx.drawImage(tint, 0, 0, rw, rh, rx, ry, rw, rh)
  ctx.globalCompositeOperation = 'source-over'
}

/** Applies a mask style to everyone not kept, on a canvas already holding the photo. */
export function applyMask(
  ctx: CanvasRenderingContext2D,
  style: MaskStyle,
  targets: MaskTarget[],
  kept: Set<number>,
  outlines: Map<number, Outline>,
) {
  const hidden = targets.filter((t) => !kept.has(t.id))
  if (style === 'pixel') pixelate(ctx, hidden.map((t) => t.face), 'face')
  if (style === 'silhouette') {
    // Paint on a separate layer: people further back first, so nearer ones sit
    // on top, then cut the kept people out so no color ever lands on them.
    if (layer.width !== ctx.canvas.width || layer.height !== ctx.canvas.height) {
      layer.width = ctx.canvas.width
      layer.height = ctx.canvas.height
    }
    const l = layer.getContext('2d')!
    l.clearRect(0, 0, layer.width, layer.height)
    const byArea = (a: MaskTarget, b: MaskTarget) => a.body.width * a.body.height - b.body.width * b.body.height
    for (const t of [...hidden].sort(byArea)) {
      const o = outlines.get(t.id)
      if (o) drawSilhouette(l, o, t.color)
    }
    for (const t of targets.filter((t) => kept.has(t.id))) {
      const o = outlines.get(t.id)
      if (o) drawSilhouette(l, o, '#000', 'destination-out')
    }
    ctx.drawImage(layer, 0, 0)
  }
}
