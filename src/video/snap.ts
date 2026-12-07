import type { FaceBox } from '../engine/renderer'
import { detectFaces, type DetectedFace, type Point } from '../face/detector'
import { detectPeople, headFromPerson } from '../face/people'
import type { RegionKind } from './mosaic'

// Look in an area this many times the drawn box, then zoom it up so a small
// or distant face is big enough for the model.
const SEARCH_SCALE = 2.5
const CROP_EDGE = 512

const crop = document.createElement('canvas')

export interface Snapped {
  face: DetectedFace
  kind: RegionKind
}

/**
 * Looks for a face around a box the user drew on the current video frame:
 * first with the long-range face model, then for a person whose head is in
 * the box (side views, far away). Returns it in 0..1 frame coords, or null.
 */
export async function findFaceNear(
  video: HTMLVideoElement,
  box: FaceBox,
  detect: typeof detectFaces = (img, w, h, grids) => detectFaces(img, w, h, grids, 'full'),
  people: typeof detectPeople = detectPeople,
): Promise<Snapped | null> {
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

  const toFrame = (p: Point): Point => ({ x: (sx + p.x * sw) / W, y: (sy + p.y * sh) / H })
  const toFrameBox = (f: FaceBox): FaceBox => {
    const tl = toFrame({ x: f.x, y: f.y })
    return { x: tl.x, y: tl.y, width: (f.width * sw) / W, height: (f.height * sh) / H }
  }

  // The crop is already zoomed in, so no extra tiles are needed.
  const found = (await detect(crop, crop.width, crop.height, [])) ?? []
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

  const face = closest(box, faces)
  if (face) return { face, kind: 'face' }

  const heads = (await people(crop, crop.width, crop.height)).map((p) =>
    toFrameBox(headFromPerson(p, crop.width, crop.height)),
  )
  const head = closest(box, heads)
  return head ? { face: head, kind: 'head' } : null
}

/** The box whose center is closest to the middle of `box`, within about a box size. */
function closest<T extends FaceBox>(box: FaceBox, candidates: T[]): T | null {
  const bx = box.x + box.width / 2
  const by = box.y + box.height / 2
  let best: T | null = null
  let bestDist = Infinity
  for (const f of candidates) {
    const d = Math.hypot((f.x + f.width / 2 - bx) / box.width, (f.y + f.height / 2 - by) / box.height)
    if (d < 1 && d < bestDist) {
      best = f
      bestDist = d
    }
  }
  return best
}
