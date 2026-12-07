import type { FaceBox } from '../engine/renderer'
import { detectFaces, type DetectedFace, type Point } from '../face/detector'

// Look in an area this many times the drawn box, then zoom it up so a small
// or distant face is big enough for the model.
const SEARCH_SCALE = 2.5
const CROP_EDGE = 512

const crop = document.createElement('canvas')

/**
 * Looks for a face around a box the user drew on the current video frame.
 * Returns the face (with eye positions when found) in 0..1 frame coords, or
 * null when there is none, e.g. a hat or a hand hides it.
 */
export async function findFaceNear(
  video: HTMLVideoElement,
  box: FaceBox,
  detect: typeof detectFaces = detectFaces,
): Promise<DetectedFace | null> {
  const W = video.videoWidth
  const H = video.videoHeight
  if (!W || !H) return null

  const cx = (box.x + box.width / 2) * W
  const cy = (box.y + box.height / 2) * H
  const side = Math.max(box.width * W, box.height * H) * SEARCH_SCALE
  const sx = Math.max(0, cx - side / 2)
  const sy = Math.max(0, cy - side / 2)
  const sw = Math.min(W - sx, side)
  const sh = Math.min(H - sy, side)
  if (sw < 8 || sh < 8) return null

  const k = CROP_EDGE / Math.max(sw, sh)
  crop.width = Math.round(sw * k)
  crop.height = Math.round(sh * k)
  crop.getContext('2d')!.drawImage(video, sx, sy, sw, sh, 0, 0, crop.width, crop.height)

  // The crop is already zoomed in, so no extra tiles are needed.
  const found = await detect(crop, crop.width, crop.height, [])
  if (!found?.length) return null

  const toFrame = (p: Point): Point => ({ x: (sx + p.x * sw) / W, y: (sy + p.y * sh) / H })
  const faces = found.map((f) => {
    const tl = toFrame({ x: f.x, y: f.y })
    return {
      x: tl.x,
      y: tl.y,
      width: (f.width * sw) / W,
      height: (f.height * sh) / H,
      eyes: f.eyes && ([toFrame(f.eyes[0]), toFrame(f.eyes[1])] as [Point, Point]),
    }
  })

  // The face whose center is closest to the middle of the drawn box, if it is
  // reasonably close (within the box, with some slack).
  const bx = box.x + box.width / 2
  const by = box.y + box.height / 2
  let best: DetectedFace | null = null
  let bestDist = Infinity
  for (const f of faces) {
    const dx = (f.x + f.width / 2 - bx) / box.width
    const dy = (f.y + f.height / 2 - by) / box.height
    const d = Math.hypot(dx, dy)
    if (d < 1 && d < bestDist) {
      best = f
      bestDist = d
    }
  }
  return best
}
