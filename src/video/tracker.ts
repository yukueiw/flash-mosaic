import type { FaceBox } from '../engine/renderer'

/** Where one face is: the whole face and the band across the eyes (0..1 coords). */
export interface Region {
  face: FaceBox
  eyes: FaceBox
}

/** One person's face over time: the same face linked across frames. */
export interface Track {
  id: number
  /** Found by the detector, or drawn by hand in the review step. */
  source: 'auto' | 'manual'
  /** Sorted by time. For manual tracks these are the user's keyframes. */
  points: { time: number; region: Region }[]
  /** Small picture of the face (data URL), for the people list. */
  thumb?: string
  /** Set by the user to cut the covered time short, in seconds. */
  trimStart?: number
  trimEnd?: number
}

// A face not seen for this long starts a new track if it shows up again.
const MAX_GAP = 1.0
// Keep the mosaic up a little before and after a face is seen, so a frame the
// detector missed does not flash an uncovered face. About one analysis step.
export const HOLD = 0.1
// A hand-placed box with one keyframe stays this long either side of it.
export const MANUAL_HOLD = 1.0
// Gaps up to this long are covered by sliding the box between the two sides.
// Longer gaps (rejoined fragments) are only held briefly at each end, so a
// stray detection cannot drag the mosaic across the frame for seconds.
const SLIDE_GAP = 1.0
// Fragments of one person: rejoin when the gap and the jump are this small.
const RELINK_GAP = 2.0
const RELINK_REACH = 1.5

let nextId = 1
export const newTrackId = () => nextId++

const center = (b: FaceBox) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 })

/**
 * How far apart two faces are, in face sizes. Coordinates are 0..1 on each
 * axis, so x and y are measured against the face's own width and height.
 */
function distanceInFaces(from: FaceBox, to: FaceBox) {
  const a = center(from)
  const b = center(to)
  return Math.hypot((a.x - b.x) / from.width, (a.y - b.y) / from.height)
}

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
  // Fast movement: no overlap, but the center moved less than a face size.
  const dist = distanceInFaces(last, next)
  return dist < 1 ? 1 - dist : 0
}

/** Links detections into tracks as frames arrive, greedily by best match. */
export class Tracker {
  readonly tracks: Track[] = []

  /** Adds one frame's faces; returns the track each face was assigned to. */
  add(time: number, faces: Region[]): Track[] {
    const open = this.tracks.filter((t) => time - t.points[t.points.length - 1].time <= MAX_GAP)
    const pairs: { track: Track; face: number; score: number }[] = []
    for (const track of open) {
      const last = track.points[track.points.length - 1].region.face
      faces.forEach((r, i) => {
        const score = matchScore(last, r.face)
        if (score > 0) pairs.push({ track, face: i, score })
      })
    }
    pairs.sort((a, b) => b.score - a.score)

    const assigned: Track[] = []
    const usedTracks = new Set<Track>()
    for (const p of pairs) {
      if (usedTracks.has(p.track) || assigned[p.face]) continue
      p.track.points.push({ time, region: faces[p.face] })
      usedTracks.add(p.track)
      assigned[p.face] = p.track
    }
    faces.forEach((region, i) => {
      if (assigned[i]) return
      const track: Track = { id: newTrackId(), source: 'auto', points: [{ time, region }] }
      this.tracks.push(track)
      assigned[i] = track
    })
    return assigned
  }
}

/**
 * The detector often loses a face for a moment (turning, a hand in front).
 * Rejoin a track that ends with one that starts soon after, close by and of a
 * similar size, so one person shows up once in the people list.
 */
export function relink(tracks: Track[]): Track[] {
  const sorted = [...tracks].sort((a, b) => a.points[0].time - b.points[0].time)
  const merged: Track[] = []
  for (const t of sorted) {
    const start = t.points[0]
    let best: Track | null = null
    let bestDist = Infinity
    for (const m of merged) {
      const end = m.points[m.points.length - 1]
      const gap = start.time - end.time
      if (gap <= 0 || gap > RELINK_GAP) continue
      const a = end.region.face
      const b = start.region.face
      const size = b.width / a.width
      if (size < 0.6 || size > 1.6) continue
      const dist = distanceInFaces(a, b)
      if (dist <= RELINK_REACH && dist < bestDist) {
        best = m
        bestDist = dist
      }
    }
    if (best) {
      best.points.push(...t.points)
      best.thumb ??= t.thumb
    } else {
      merged.push({ ...t, points: [...t.points] })
    }
  }
  return merged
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
  if (pts.length === 0) return null
  if (track.trimStart !== undefined && time < track.trimStart) return null
  if (track.trimEnd !== undefined && time > track.trimEnd) return null
  const manual = track.source === 'manual'
  const hold = manual ? MANUAL_HOLD : HOLD
  const first = pts[0]
  const last = pts[pts.length - 1]
  if (time < first.time - hold || time > last.time + hold) return null
  if (time <= first.time) return first.region
  if (time >= last.time) return last.region

  let i = 1
  while (pts[i].time < time) i++
  const a = pts[i - 1]
  const b = pts[i]
  // Short gaps: the face is most likely still there, so keep covering it.
  // Hand-placed keyframes always connect.
  if (!manual && b.time - a.time > SLIDE_GAP) {
    if (time - a.time <= HOLD) return a.region
    if (b.time - time <= HOLD) return b.region
    return null
  }
  const k = (time - a.time) / (b.time - a.time)
  return { face: lerpBox(a.region.face, b.region.face, k), eyes: lerpBox(a.region.eyes, b.region.eyes, k) }
}

/** Sets a manual track's box at `time`, replacing a keyframe within 1/20 s. */
export function setKeyframe(track: Track, time: number, region: Region): Track {
  const points = track.points.filter((p) => Math.abs(p.time - time) > 0.05)
  points.push({ time, region })
  points.sort((a, b) => a.time - b.time)
  return { ...track, points }
}

/** First and last moment the track is covered, in seconds. */
export function trackSpan(track: Track): [number, number] {
  const hold = track.source === 'manual' ? MANUAL_HOLD : HOLD
  let start = Math.max(0, track.points[0].time - hold)
  let end = track.points[track.points.length - 1].time + hold
  if (track.trimStart !== undefined) start = Math.max(start, track.trimStart)
  if (track.trimEnd !== undefined) end = Math.min(end, track.trimEnd)
  return [start, end]
}

/** The covered time before any trimming. */
export function fullSpan(track: Track): [number, number] {
  return trackSpan({ ...track, trimStart: undefined, trimEnd: undefined })
}
