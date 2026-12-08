import { InteractiveSegmenter, type BrushMode } from '@mediapipe/tasks-vision'

// BrushMode is declared as an enum in the types but not exported at runtime.
const POSITIVE = 1 as BrushMode
const NEGATIVE = 2 as BrushMode
import type { FaceBox } from '../engine/renderer'
import { getFileset } from './detector'
import { samOutline, samPersonAt } from './sam'

// MagicTouch v2 (Google MediaPipe, Apache-2.0): given strokes saying "this"
// and "not this", it cuts out one object. We stroke down the middle of the
// person we want and down the middle of everyone else nearby, so people who
// touch or overlap come out as separate outlines.
// The model looks at a small picture; a crop bigger than this only costs time.
const CROP_EDGE = 1024
// Room around the person box, so arms and hair at the edge are not cut off.
const PAD = 0.15
// Points down a person's middle, as fractions of their box height: head, chest, belly, hips.
// Prompt strokes run from the face down through the neck to the chest, in face
// heights. That stays on the person whether they stand, kneel or lie down,
// unlike a line down the middle of the body box.
const NECK = [0, 0.5, 1, 1.6]

/** What happened while outlining, for the ?debug=1 view. */
export const outlineLog: string[] = []
const log = (line: string) => {
  outlineLog.push(line)
  if (outlineLog.length > 40) outlineLog.shift()
}

// Newest model first; the older one is the fallback if a file is missing.
const MODEL_PATHS = ['/models/interactive_segmentation.task', '/models/magic_touch.tflite']

let segmenterPromise: Promise<InteractiveSegmenter | null> | null = null

function getSegmenter() {
  segmenterPromise ??= (async () => {
    for (const path of MODEL_PATHS) {
      try {
        const seg = await InteractiveSegmenter.createFromOptions(await getFileset(), {
          baseOptions: { modelAssetPath: path },
        })
        log(`model: loaded ${path}`)
        return seg
      } catch (err) {
        log(`model: ${path} failed (${String(err).slice(0, 120)})`)
      }
    }
    console.warn('Person outlines unavailable')
    return null
  })()
  return segmenterPromise
}

/** One person's outline: an alpha mask covering `rect` (0..1 image coords). */
export interface Outline {
  rect: FaceBox
  /** White where the person is, transparent elsewhere; any size, stretched over `rect`. */
  mask: HTMLCanvasElement
}

const crop = document.createElement('canvas')

const neck = (f: FaceBox) => NECK.map((k) => ({ x: f.x + f.width / 2, y: f.y + f.height * (0.5 + k) }))
// Without a seen face (back to the camera, face hidden) a guessed head can be
// far off, so point at the middle of the body box instead.
const middle = (b: FaceBox) => [0.35, 0.5].map((k) => ({ x: b.x + b.width / 2, y: b.y + b.height * k }))
const prompt = (body: FaceBox, face: FaceBox | null) => (face ? neck(face) : middle(body))

/**
 * The outline of the person in `box`, kept apart from `others` (everyone else
 * in the photo). Falls back to a simple head-and-body shape when the model is
 * missing or finds too little.
 */
// One outline at a time: the crop canvas and the models are shared.
let queue: Promise<unknown> = Promise.resolve()

// A number per photo, so a shared crop's encoding is never reused for another photo.
const imageIds = new WeakMap<object, number>()
let nextImageId = 1
function imageId(image: object): number {
  let id = imageIds.get(image)
  if (!id) imageIds.set(image, (id = nextImageId++))
  return id
}

/** The box of the person under a tap (0..1 coords), or null; runs in the same queue as outlines. */
export function findPersonAt(image: HTMLCanvasElement, x: number, y: number): Promise<FaceBox | null> {
  const run = queue.then(() => samPersonAt(image, x, y, log))
  queue = run.catch(() => undefined)
  return run
}

export function outlinePerson(...args: Parameters<typeof outlineOne>): Promise<Outline> {
  const run = queue.then(() => outlineOne(...args))
  queue = run.catch(() => undefined)
  return run
}

async function outlineOne(
  image: CanvasImageSource & TexImageSource,
  width: number,
  height: number,
  box: FaceBox,
  face: FaceBox | null,
  others: { body: FaceBox; face: FaceBox | null; taps?: { x: number; y: number }[] }[] = [],
  /** Where the user tapped this person, if they were added by hand (0..1 image coords). */
  taps: { x: number; y: number }[] = [],
  /**
   * A crop shared with people nearby (0..1 coords): small people close
   * together are outlined from one crop, encoded once, which saves seconds each.
   */
  region: FaceBox | null = null,
): Promise<Outline> {
  // The people model sometimes boxes only the head and shoulders of someone
  // standing in a crowd. With a seen face, make room for a whole body below it.
  if (face && box.y + box.height < face.y + face.height * 4) {
    const bottom = Math.min(1, face.y + face.height * 8)
    const left = Math.max(0, Math.min(box.x, face.x - face.width * 1.8))
    const right = Math.min(1, Math.max(box.x + box.width, face.x + face.width * 2.8))
    box = { x: left, y: Math.min(box.y, face.y), width: right - left, height: bottom - Math.min(box.y, face.y) }
    log('  box extended below the face')
  }
  const around = region ?? box
  const pad = region ? 0.05 : PAD
  const x = Math.max(0, around.x - around.width * pad)
  const y = Math.max(0, around.y - around.height * pad)
  const x2 = Math.min(1, around.x + around.width * (1 + pad))
  const y2 = Math.min(1, around.y + around.height * (1 + pad))
  const rect = { x, y, width: x2 - x, height: y2 - y }
  const sw = rect.width * width
  const sh = rect.height * height
  // Always scale the crop to the model's working size, up as well as down:
  // a person only 100 px tall in a small photo is too small to outline well.
  const k = CROP_EDGE / Math.max(sw, sh)
  const cw = Math.max(8, Math.round(sw * k))
  const ch = Math.max(8, Math.round(sh * k))

  crop.width = cw
  crop.height = ch
  crop.getContext('2d')!.drawImage(image, x * width, y * height, sw, sh, 0, 0, cw, ch)
  // Image coords -> crop coords (0..1); points outside the crop are dropped.
  const toCrop = (p: { x: number; y: number }) => ({ x: (p.x - rect.x) / rect.width, y: (p.y - rect.y) / rect.height })
  const inside = (p: { x: number; y: number }) => p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1
  const px = (p: { x: number; y: number }) => ({ x: p.x * cw, y: p.y * ch })

  // SlimSAM first: a box around the person is a much clearer prompt than strokes.
  const tl = px(toCrop({ x: box.x, y: box.y }))
  const br = px(toCrop({ x: box.x + box.width, y: box.y + box.height }))
  const viaSam = await samOutline(
    crop,
    {
      box: { x1: tl.x, y1: tl.y, x2: br.x, y2: br.y },
      include: (taps.length > 0 ? taps : face ? [{ x: face.x + face.width / 2, y: face.y + face.height / 2 }] : [])
        .map((p) => px(toCrop(p)))
        .filter((p) => p.x >= 0 && p.y >= 0 && p.x <= cw && p.y <= ch),
      exclude: others.flatMap((o) => (o.taps?.length ? o.taps : prompt(o.body, o.face)).map(toCrop).filter(inside).map(px)),
    },
    log,
    region ? `${imageId(image)}:${x},${y},${x2},${y2}` : '',
  )
  if (viaSam) {
    // The mask canvas covers only the person; place it within the crop.
    return {
      rect: {
        x: rect.x + viaSam.x * rect.width,
        y: rect.y + viaSam.y * rect.height,
        width: viaSam.width * rect.width,
        height: viaSam.height * rect.height,
      },
      mask: viaSam.canvas,
    }
  }

  const model = await getSegmenter()
  if (model) {
    const onNeck = prompt(box, face).map(toCrop).filter(inside)
    const positive = onNeck.length > 0 ? onNeck : [toCrop({ x: box.x + box.width / 2, y: box.y + box.height / 2 })]
    const strokes = [
      { brushMode: POSITIVE, point: positive, isCompleted: true },
      ...others
        .map((o) => prompt(o.body, o.face).map(toCrop).filter(inside))
        .filter((pts) => pts.length > 0)
        .map((point) => ({ brushMode: NEGATIVE, point, isCompleted: true })),
    ]
    try {
      model.setImage(crop)
      const result = model.segment(strokes)
      const values = result.hasUint8Array() ? result.getAsUint8Array() : result.getAsFloat32Array()
      const { mask, note } = toAlpha(values, result.width, result.height)
      log(`crop ${cw}×${ch}, ${strokes.length} strokes → ${note}`)
      result.close()
      if (mask) return { rect, mask }
    } catch (err) {
      log(`outline failed (${String(err).slice(0, 160)})`)
      console.warn('Outline failed, using a plain shape:', err)
    }
  }
  return { rect, mask: plainShape(cw, ch, box, rect) }
}

/**
 * Mask values to a white-on-transparent canvas. The model's output scale is
 * not documented, so the cut-off is picked from the values themselves:
 * 0..255 bytes, 0..1 probabilities, or raw scores around 0. Null when the
 * result is nearly empty or nearly everything (not one person).
 */
function toAlpha(values: Float32Array | Uint8Array, w: number, h: number): { mask: HTMLCanvasElement | null; note: string } {
  let min = Infinity
  let max = -Infinity
  for (let i = 0; i < values.length; i++) {
    if (values[i] < min) min = values[i]
    if (values[i] > max) max = values[i]
  }
  const cut = max > 1.5 ? (max > 2 && max <= 255 && min >= 0 ? max / 2 : 0) : min < 0 ? 0 : 0.5
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')!
  const img = ctx.createImageData(w, h)
  let count = 0
  for (let i = 0; i < values.length; i++) {
    if (values[i] <= cut) continue
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = img.data[i * 4 + 3] = 255
    count++
  }
  const share = count / values.length
  const note = `mask ${w}×${h}, values ${min.toFixed(2)}..${max.toFixed(2)}, cut ${cut.toFixed(2)}, covers ${(share * 100).toFixed(0)}%`
  if (share < 0.03 || share > 0.95) return { mask: null, note: note + ' → plain shape' }
  ctx.putImageData(img, 0, 0)
  return { mask: c, note: note + ' → used' }
}

/** A rounded head on rounded shoulders, filling the person box. */
function plainShape(cw: number, ch: number, box: FaceBox, rect: FaceBox): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = cw
  c.height = ch
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#fff'
  // The person box inside the padded rect, in crop pixels.
  const bx = ((box.x - rect.x) / rect.width) * cw
  const by = ((box.y - rect.y) / rect.height) * ch
  const bw = (box.width / rect.width) * cw
  const bh = (box.height / rect.height) * ch
  const head = Math.min(bw * 0.45, bh * 0.22)
  ctx.beginPath()
  ctx.ellipse(bx + bw / 2, by + head * 0.6, head * 0.5, head * 0.6, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.beginPath()
  // As wide as the box: a person box is usually set by the shoulders.
  ctx.roundRect(bx, by + head * 1.1, bw, bh - head * 1.1, [bw * 0.3, bw * 0.3, bw * 0.08, bw * 0.08])
  ctx.fill()
  return c
}
