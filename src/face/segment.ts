import { ImageSegmenter } from '@mediapipe/tasks-vision'
import type { FaceBox } from '../engine/renderer'
import { getFileset } from './detector'

// DeepLab v3 (Google MediaPipe, Apache-2.0): labels every pixel with one of 21
// everyday classes, "person" among them. Run on a crop around one person, it
// gives that person's outline.
const MODEL_PATH = '/models/deeplab_v3.tflite'
// The model's input is small, so a crop bigger than this only costs time.
const CROP_EDGE = 512
// Room around the person box, so arms and hair at the edge are not cut off.
const PAD = 0.12

let segmenterPromise: Promise<{ seg: ImageSegmenter; person: number } | null> | null = null

function getSegmenter() {
  segmenterPromise ??= (async () => {
    try {
      const seg = await ImageSegmenter.createFromOptions(await getFileset(), {
        baseOptions: { modelAssetPath: MODEL_PATH },
        runningMode: 'IMAGE',
        outputCategoryMask: true,
        outputConfidenceMasks: false,
      })
      const person = seg.getLabels().findIndex((l) => l.toLowerCase() === 'person')
      return { seg, person: person >= 0 ? person : 15 }
    } catch (err) {
      console.warn('Person outlines unavailable:', err)
      return null
    }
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

/**
 * The outline of the person in `box`. Falls back to a simple head-and-body
 * shape when the outline model is missing or finds nobody in the crop.
 */
export async function outlinePerson(
  image: CanvasImageSource & TexImageSource,
  width: number,
  height: number,
  box: FaceBox,
): Promise<Outline> {
  const x = Math.max(0, box.x - box.width * PAD)
  const y = Math.max(0, box.y - box.height * PAD)
  const x2 = Math.min(1, box.x + box.width * (1 + PAD))
  const y2 = Math.min(1, box.y + box.height * (1 + PAD))
  const rect = { x, y, width: x2 - x, height: y2 - y }
  const sw = rect.width * width
  const sh = rect.height * height
  const k = Math.min(1, CROP_EDGE / Math.max(sw, sh))
  const cw = Math.max(8, Math.round(sw * k))
  const ch = Math.max(8, Math.round(sh * k))

  const model = await getSegmenter()
  if (model) {
    crop.width = cw
    crop.height = ch
    crop.getContext('2d')!.drawImage(image, x * width, y * height, sw, sh, 0, 0, cw, ch)
    const result = model.seg.segment(crop)
    const cat = result.categoryMask
    if (cat) {
      const labels = cat.getAsUint8Array()
      const mask = document.createElement('canvas')
      mask.width = cat.width
      mask.height = cat.height
      const ctx = mask.getContext('2d')!
      const img = ctx.createImageData(cat.width, cat.height)
      let count = 0
      for (let i = 0; i < labels.length; i++) {
        if (labels[i] !== model.person) continue
        img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = img.data[i * 4 + 3] = 255
        count++
      }
      cat.close()
      result.close()
      // Too little found (a sliver, or the wrong thing): use the plain shape.
      if (count > labels.length * 0.04) {
        ctx.putImageData(img, 0, 0)
        return { rect, mask }
      }
    } else {
      result.close()
    }
  }
  return { rect, mask: plainShape(cw, ch, box, rect) }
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
