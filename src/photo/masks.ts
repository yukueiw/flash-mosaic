import type { FaceBox } from '../engine/renderer'
import type { DetectedFace } from '../face/detector'
import { headFromPerson, personHasFace } from '../face/people'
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
  color: string
}

/**
 * Everyone in the photo: each person the people model found (with their face
 * if one sits in their head area), plus faces with no person around them
 * (close-ups, where the body is out of frame).
 */
export function buildTargets(people: FaceBox[], faces: DetectedFace[], width: number, height: number): MaskTarget[] {
  const fromPeople = people.map((p) => {
    const face = faces.find((f) => personHasFace(p, [f]))
    return { body: p, face: face ?? headFromPerson(p, width, height) }
  })
  const lonelyFaces = faces
    .filter((f) => !people.some((p) => personHasFace(p, [f])))
    .map((f) => ({
      // Head and shoulders around the face.
      body: { x: f.x - f.width * 0.8, y: f.y - f.height * 0.3, width: f.width * 2.6, height: f.height * 3 },
      face: f,
    }))
  return [...fromPeople, ...lonelyFaces]
    .sort((a, b) => a.body.x - b.body.x)
    .map((t, i) => ({ ...t, id: i + 1, color: PASTELS[i % PASTELS.length] }))
}

/** The person to keep by default: the biggest one, who is usually the subject. */
export function mainSubject(targets: MaskTarget[]): number | null {
  let best: MaskTarget | null = null
  for (const t of targets) if (!best || t.body.width * t.body.height > best.body.width * best.body.height) best = t
  return best?.id ?? null
}

/** The target under a point (0..1 coords), smallest first so people in front win. */
export function targetAt(targets: MaskTarget[], x: number, y: number): MaskTarget | null {
  const hits = targets.filter((t) => x >= t.body.x && x <= t.body.x + t.body.width && y >= t.body.y && y <= t.body.y + t.body.height)
  hits.sort((a, b) => a.body.width * a.body.height - b.body.width * b.body.height)
  return hits[0] ?? null
}

const tint = document.createElement('canvas')

/** Fills one person's outline with a flat color, grown by a couple of pixels so edges are covered. */
export function drawSilhouette(ctx: CanvasRenderingContext2D, outline: Outline, color: string) {
  const W = ctx.canvas.width
  const H = ctx.canvas.height
  const rx = Math.round(outline.rect.x * W)
  const ry = Math.round(outline.rect.y * H)
  const rw = Math.max(1, Math.round(outline.rect.width * W))
  const rh = Math.max(1, Math.round(outline.rect.height * H))
  tint.width = rw
  tint.height = rh
  const t = tint.getContext('2d')!
  t.imageSmoothingEnabled = true
  const grow = Math.max(1.5, Math.min(rw, rh) * 0.008)
  for (const [dx, dy] of [[0, 0], [grow, 0], [-grow, 0], [0, grow], [0, -grow]]) t.drawImage(outline.mask, dx, dy, rw, rh)
  t.globalCompositeOperation = 'source-in'
  t.fillStyle = color
  t.fillRect(0, 0, rw, rh)
  ctx.drawImage(tint, rx, ry)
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
    for (const t of hidden) {
      const o = outlines.get(t.id)
      if (o) drawSilhouette(ctx, o, t.color)
    }
  }
}
