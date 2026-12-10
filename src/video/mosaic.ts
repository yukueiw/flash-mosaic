import type { FaceBox } from '../engine/renderer'
import type { DetectedFace } from '../face/detector'

export type Coverage = 'eyes' | 'face'
/** What the export does to people: a mosaic (eyes or face), or colour silhouettes. */
export type VideoStyle = Coverage | 'silhouette'
/** Silhouettes are a test for short clips: every frame is segmented. */
export const SILHOUETTE_MAX_SECONDS = 10

/** A face box from the face model, or a head estimated from a person's body. */
export type RegionKind = 'face' | 'head'

// Whole-face mode: a little beyond the detector's tight box.
const FACE_PAD = 0.15
// Blocks across the covered area. Fewer = harder to recognise. The eye band
// is short, so it needs bigger blocks to hide eye shape.
const BLOCKS_ACROSS: Record<Coverage, number> = { face: 8, eyes: 5 }
const MIN_BLOCK_PX = 6

const small = document.createElement('canvas')
const smallCtx = small.getContext('2d')!

/**
 * A band across both eyes, in 0..1 coords. Uses the eye positions when the
 * model gives them (follows head tilt), otherwise the usual spot in the box.
 */
export function eyeBand(face: DetectedFace, width: number, height: number, kind: RegionKind = 'face'): FaceBox {
  const fw = face.width * width
  const fh = face.height * height
  let cx: number, cy: number, w: number, h: number
  if (face.eyes) {
    const [a, b] = face.eyes
    const ax = a.x * width, ay = a.y * height, bx = b.x * width, by = b.y * height
    const dist = Math.hypot(ax - bx, ay - by)
    cx = (ax + bx) / 2
    cy = (ay + by) / 2
    w = Math.max(dist * 2.1, fw * 0.8) + Math.abs(ax - bx) * 0.1
    h = Math.max(dist * 0.9, fh * 0.26) + Math.abs(ay - by)
  } else if (kind === 'head') {
    // A head estimated from the body includes hair and is less certain: a
    // taller band around the middle.
    cx = (face.x + face.width / 2) * width
    cy = (face.y + face.height * 0.5) * height
    w = fw * 0.95
    h = fh * 0.42
  } else {
    cx = (face.x + face.width / 2) * width
    cy = (face.y + face.height * 0.38) * height
    w = fw * 0.9
    h = fh * 0.32
  }
  return { x: (cx - w / 2) / width, y: (cy - h / 2) / height, width: w / width, height: h / height }
}

/** Pixelates each box on the canvas in place. Boxes are in 0..1 coords. */
export function pixelate(ctx: CanvasRenderingContext2D, boxes: FaceBox[], coverage: Coverage) {
  const pad = coverage === 'face' ? FACE_PAD : 0
  const { width: W, height: H } = ctx.canvas
  for (const b of boxes) {
    const x = Math.max(0, Math.floor((b.x - b.width * pad) * W))
    const y = Math.max(0, Math.floor((b.y - b.height * pad) * H))
    const x2 = Math.min(W, Math.ceil((b.x + b.width * (1 + pad)) * W))
    const y2 = Math.min(H, Math.ceil((b.y + b.height * (1 + pad)) * H))
    const w = x2 - x
    const h = y2 - y
    if (w < 2 || h < 2) continue

    const block = Math.max(MIN_BLOCK_PX, w / BLOCKS_ACROSS[coverage])
    const cols = Math.max(1, Math.round(w / block))
    const rows = Math.max(1, Math.round(h / block))
    small.width = cols
    small.height = rows
    smallCtx.imageSmoothingEnabled = true
    smallCtx.drawImage(ctx.canvas, x, y, w, h, 0, 0, cols, rows)
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(small, 0, 0, cols, rows, x, y, w, h)
    ctx.imageSmoothingEnabled = true
  }
}
