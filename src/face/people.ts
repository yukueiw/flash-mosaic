import { ObjectDetector } from '@mediapipe/tasks-vision'
import type { FaceBox } from '../engine/renderer'
import { getFileset, overlapRatio, type DetectedFace } from './detector'

// Finds whole people, which works for side views, backs of heads and people
// too far away for a face model. The head is then estimated from the body.
// 'small' is fast enough for every video frame; 'large' is for single photos.
export type PeopleModel = 'small' | 'large'
const MODEL_PATHS: Record<PeopleModel, string> = {
  small: '/models/efficientdet_lite0.tflite',
  large: '/models/efficientdet_lite2.tflite',
}
const MIN_SCORE = 0.4
// Photos ask for less certainty: a missed person stays visible, which is the
// worse mistake for a privacy mask, and a wrong extra target can be tapped off.
const PHOTO_MIN_SCORE = 0.3
// Someone leaving the frame shows up as a thin slice of arm or shoulder at the
// edge. Only count people cut off by the left or right edge when the model is
// sure and the box still looks like a body, not a sliver.
const EDGE = 0.01
const EDGE_MIN_SCORE = 0.6
const EDGE_MAX_TALLNESS = 3.2

const detectors = new Map<PeopleModel, Promise<ObjectDetector | null>>()

function getDetector(model: PeopleModel): Promise<ObjectDetector | null> {
  let promise = detectors.get(model)
  if (!promise) {
    promise = (async () => {
      try {
        return await ObjectDetector.createFromOptions(await getFileset(), {
          baseOptions: { modelAssetPath: MODEL_PATHS[model] },
          runningMode: 'IMAGE',
          scoreThreshold: model === 'large' ? PHOTO_MIN_SCORE : MIN_SCORE,
          categoryAllowlist: ['person'],
          maxResults: 30,
        })
      } catch (err) {
        console.warn(`Person detection (${model}) unavailable:`, err)
        // The large model is optional; fall back to the small one.
        return model === 'large' ? getDetector('small') : null
      }
    })()
    detectors.set(model, promise)
  }
  return promise
}

const crop = document.createElement('canvas')

/**
 * People in the image, as boxes in 0..1 coords; [] when the model is missing.
 * Landscape frames are also scanned as two overlapping halves, so people far
 * away are big enough for the model.
 */
export async function detectPeople(
  image: CanvasImageSource & TexImageSource,
  width: number,
  height: number,
  // 'overlap': a box mostly inside a bigger one is the same person (video heads).
  // 'iou': only near-identical boxes are the same person, so someone kneeling in
  // front of a standing person stays a separate person (photo silhouettes).
  dedupe: 'overlap' | 'iou' = 'overlap',
  model: PeopleModel = 'small',
): Promise<FaceBox[]> {
  const detector = await getDetector(model)
  if (!detector) return []

  const found: (FaceBox & { score: number })[] = []
  const collect = (source: TexImageSource, sx: number, sw: number, cw: number) => {
    for (const d of detector.detect(source).detections) {
      const b = d.boundingBox
      if (!b) continue
      found.push({
        x: (sx + (b.originX * sw) / cw) / width,
        // Halves keep the full height, so y needs no mapping.
        y: b.originY / height,
        width: (b.width * sw) / cw / width,
        height: b.height / height,
        score: d.categories[0]?.score ?? 0,
      })
    }
  }

  collect(image, 0, width, width)
  if (width > height * 1.2) {
    const half = width * 0.6
    crop.width = Math.round(half)
    crop.height = height
    const ctx = crop.getContext('2d')!
    for (const sx of [0, width - half]) {
      ctx.drawImage(image, sx, 0, half, height, 0, 0, crop.width, crop.height)
      collect(crop, sx, half, crop.width)
    }
  }

  const believable = found.filter((p) => {
    const atEdge = p.x <= EDGE || p.x + p.width >= 1 - EDGE
    if (!atEdge) return true
    const tallness = (p.height * height) / (p.width * width)
    return p.score >= EDGE_MIN_SCORE && tallness <= EDGE_MAX_TALLNESS
  })
  const kept: (FaceBox & { score: number })[] = []
  for (const p of believable.sort((a, b) => b.score - a.score)) {
    if (kept.every((k) => (dedupe === 'iou' ? iou(k, p) < 0.5 : overlapRatio(k, p) < 0.6))) kept.push(p)
  }
  return kept.map(({ x, y, width: w, height: h }) => ({ x, y, width: w, height: h }))
}

function iou(a: FaceBox, b: FaceBox): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  if (w <= 0 || h <= 0) return 0
  const both = w * h
  return both / (a.width * a.height + b.width * b.height - both)
}

/**
 * Where the head probably is in a person box. Standing people are about 7
 * heads tall; a box that is not much taller than wide is a close-up of head
 * and shoulders, where the head takes up the top part.
 */
export function headFromPerson(p: FaceBox, width: number, height: number): FaceBox {
  const pw = p.width * width
  const ph = p.height * height
  const tallness = ph / pw
  // 0 for a head-and-shoulders crop, 1 for a full standing body.
  const k = Math.min(1, Math.max(0, (tallness - 1.2) / (2.2 - 1.2)))
  const headH = ph * (0.45 + (0.16 - 0.45) * k)
  // Heads with hair are about as wide as tall; erring wide is the safer mistake.
  const headW = Math.min(pw * 0.95, headH * 1.0)
  const cx = (p.x + p.width / 2) * width
  const top = p.y * height + ph * 0.01
  return { x: (cx - headW / 2) / width, y: top / height, width: headW / width, height: headH / height }
}

/** True when a found face already sits in the top part of this person. */
export function personHasFace(p: FaceBox, faces: FaceBox[]): boolean {
  return faces.some((f) => {
    const cx = f.x + f.width / 2
    const cy = f.y + f.height / 2
    return cx >= p.x && cx <= p.x + p.width && cy >= p.y && cy <= p.y + p.height * 0.45
  })
}

/** Heads of people whose face the face model did not find. */
export async function findHeadsWithoutFaces(
  image: CanvasImageSource & TexImageSource,
  width: number,
  height: number,
  faces: DetectedFace[],
): Promise<FaceBox[]> {
  const people = await detectPeople(image, width, height)
  return people.filter((p) => !personHasFace(p, faces)).map((p) => headFromPerson(p, width, height))
}
