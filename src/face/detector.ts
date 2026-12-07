import { FaceDetector, FilesetResolver } from '@mediapipe/tasks-vision'
import type { FaceBox } from '../engine/renderer'

// Files are served from our own site (see scripts/setup-assets.mjs). Nothing
// about the photo is sent anywhere; detection runs in the browser.
const WASM_PATH = '/mediapipe'
const MODEL_PATH = '/models/blaze_face_short_range.tflite'

// The model looks at a small thumbnail of whatever it is given, so faces far
// from the camera vanish. Also scanning overlapping tiles makes them bigger.
/** Photos: 2x2 and 3x3. Video uses only 2x2 to stay fast enough. */
export const PHOTO_GRIDS = [2, 3]
export const VIDEO_GRIDS = [2]
const TILE_OVERLAP = 1.5
const TILE_MAX_EDGE = 1024

let detectorPromise: Promise<FaceDetector | null> | null = null

function getDetector(): Promise<FaceDetector | null> {
  detectorPromise ??= (async () => {
    try {
      const fileset = await FilesetResolver.forVisionTasks(WASM_PATH)
      return await FaceDetector.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL_PATH },
        runningMode: 'IMAGE',
        minDetectionConfidence: 0.5,
      })
    } catch (err) {
      console.warn('Face detection unavailable:', err)
      return null
    }
  })()
  return detectorPromise
}

interface Scored extends FaceBox {
  score: number
}

function overlapRatio(a: FaceBox, b: FaceBox): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  if (w <= 0 || h <= 0) return 0
  const smaller = Math.min(a.width * a.height, b.width * b.height)
  return (w * h) / smaller
}

/** The same face found in several tiles: keep the most confident one. */
function mergeDuplicates(found: Scored[]): FaceBox[] {
  const kept: Scored[] = []
  for (const f of [...found].sort((a, b) => b.score - a.score)) {
    if (kept.every((k) => overlapRatio(k, f) < 0.5)) kept.push(f)
  }
  return kept.map(({ x, y, width, height }) => ({ x, y, width, height }))
}

/** Returns face boxes in 0..1 coordinates, or null if detection is unavailable. */
export async function detectFaces(
  image: CanvasImageSource & TexImageSource,
  width: number,
  height: number,
  grids: number[] = PHOTO_GRIDS,
): Promise<FaceBox[] | null> {
  const detector = await getDetector()
  if (!detector) return null

  const found: Scored[] = []
  const collect = (source: TexImageSource, sx: number, sy: number, sw: number, sh: number, cw: number, ch: number) => {
    for (const d of detector.detect(source).detections) {
      const b = d.boundingBox
      if (!b) continue
      found.push({
        x: (sx + (b.originX * sw) / cw) / width,
        y: (sy + (b.originY * sh) / ch) / height,
        width: (b.width * sw) / cw / width,
        height: (b.height * sh) / ch / height,
        score: d.categories[0]?.score ?? 0,
      })
    }
  }

  collect(image, 0, 0, width, height, width, height)

  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')!
  for (const n of grids) {
    const tw = Math.min(width, (width / n) * TILE_OVERLAP)
    const th = Math.min(height, (height / n) * TILE_OVERLAP)
    const scale = Math.min(1, TILE_MAX_EDGE / Math.max(tw, th))
    canvas.width = Math.round(tw * scale)
    canvas.height = Math.round(th * scale)
    for (let row = 0; row < n; row++) {
      for (let col = 0; col < n; col++) {
        const sx = n === 1 ? 0 : ((width - tw) * col) / (n - 1)
        const sy = n === 1 ? 0 : ((height - th) * row) / (n - 1)
        ctx.drawImage(image, sx, sy, tw, th, 0, 0, canvas.width, canvas.height)
        collect(canvas, sx, sy, tw, th, canvas.width, canvas.height)
      }
    }
  }
  // Let the page breathe so progress keeps moving.
  await new Promise((r) => setTimeout(r, 0))

  return mergeDuplicates(found)
}
