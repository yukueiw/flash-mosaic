import type { FaceBox } from '../engine/renderer'

/** Where one face is: the whole face and the band across the eyes (0..1 coords). */
export interface Region {
  face: FaceBox
  eyes: FaceBox
}

/** Faces found in one analysed frame. */
export interface FrameFaces {
  time: number
  faces: Region[]
}

/** One person's face over time: the same face linked across frames. */
export interface Track {
  id: number
  points: { time: number; region: Region }[]
}

// A face not seen for this long starts a new track if it shows up again.
const MAX_GAP = 1.0
// Keep the mosaic up a little before and after a face is seen, so a frame the
// detector missed does not flash an uncovered face. About one analysis step.
export const HOLD = 0.1

const center = (b: FaceBox) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 })

function iou(a: FaceBox, b: FaceBox) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  if (w <= 0 || h <= 0) return 0
  const inter = w * h
  return inter / (a.width * a.height + b.width * b.height - inter)
}

/** How well a new detection continues a track: higher is better, 0 means no. */
function matchScore(last: FaceBox, next: FaceBox) {
  const overlap = iou(last, next)
  if (overlap > 0.1) return 1 + overlap
  // Fast movement: no overlap, but the center moved less than a face width.
  const a = center(last)
  const b = center(next)
  const dist = Math.hypot(a.x - b.x, a.y - b.y)
  const reach = Math.max(last.width, last.height)
  return dist < reach ? 1 - dist / reach : 0
}

/** Links per-frame detections into tracks, greedily by best match. */
export function buildTracks(frames: FrameFaces[]): Track[] {
  const tracks: Track[] = []
  let nextId = 1

  for (const frame of frames) {
    const open = tracks.filter((t) => frame.time - t.points[t.points.length - 1].time <= MAX_GAP)
    const pairs: { track: Track; face: number; score: number }[] = []
    for (const track of open) {
      const last = track.points[track.points.length - 1].region.face
      frame.faces.forEach((r, i) => {
        const score = matchScore(last, r.face)
        if (score > 0) pairs.push({ track, face: i, score })
      })
    }
    pairs.sort((a, b) => b.score - a.score)

    const usedTracks = new Set<Track>()
    const usedFaces = new Set<number>()
    for (const p of pairs) {
      if (usedTracks.has(p.track) || usedFaces.has(p.face)) continue
      p.track.points.push({ time: frame.time, region: frame.faces[p.face] })
      usedTracks.add(p.track)
      usedFaces.add(p.face)
    }
    frame.faces.forEach((region, i) => {
      if (!usedFaces.has(i)) tracks.push({ id: nextId++, points: [{ time: frame.time, region }] })
    })
  }
  return tracks
}

const lerpBox = (a: FaceBox, b: FaceBox, k: number): FaceBox => ({
  x: a.x + (b.x - a.x) * k,
  y: a.y + (b.y - a.y) * k,
  width: a.width + (b.width - a.width) * k,
  height: a.height + (b.height - a.height) * k,
})

/** Where a track's face is at `time`, or null when it is off screen. */
export function regionAt(track: Track, time: number): Region | null {
  const pts = track.points
  const first = pts[0]
  const last = pts[pts.length - 1]
  if (time < first.time - HOLD || time > last.time + HOLD) return null
  if (time <= first.time) return first.region
  if (time >= last.time) return last.region

  let i = 1
  while (pts[i].time < time) i++
  const a = pts[i - 1]
  const b = pts[i]
  // A long gap inside a track: hold each side rather than sliding across the frame.
  if (b.time - a.time > MAX_GAP) {
    if (time - a.time <= HOLD) return a.region
    if (b.time - time <= HOLD) return b.region
    return null
  }
  const k = (time - a.time) / (b.time - a.time)
  return { face: lerpBox(a.region.face, b.region.face, k), eyes: lerpBox(a.region.eyes, b.region.eyes, k) }
}
