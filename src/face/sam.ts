// MobileSAM (Apache-2.0; a phone-sized Segment Anything) run with ONNX
// Runtime Web. Given a box around one person, a point on their face when one
// was seen, and points on the people next to them, it cuts out that person.
// Model and runtime are served from this site (see scripts/setup-assets.mjs);
// nothing is fetched from anywhere else.
import * as ort from 'onnxruntime-web/wasm'

const ENCODER = '/models/mobilesam_encoder.onnx'
const DECODER = '/models/mobilesam_decoder.onnx'
const SIZE = 1024
// Used only if the encoder wants SAM's normalized, padded square input.
const MEAN = [123.675, 116.28, 103.53]
const STD = [58.395, 57.12, 57.375]

interface Sam {
  encoder: ort.InferenceSession
  decoder: ort.InferenceSession
  /** 'hwc': the encoder takes the resized picture as 0..255 pixels and normalizes itself. */
  layout: 'hwc' | 'chw'
  /** The encoder wants a full 1024 square (fixed input size) rather than any size. */
  square: boolean
}

let samPromise: Promise<Sam | null> | null = null

function getSam(log: (line: string) => void): Promise<Sam | null> {
  samPromise ??= (async () => {
    try {
      // Single thread: threads need cross-origin isolation headers.
      ort.env.wasm.numThreads = 1
      ort.env.wasm.wasmPaths = { wasm: '/ort/ort-wasm-simd-threaded.wasm' }
      const options: ort.InferenceSession.SessionOptions = { executionProviders: ['wasm'] }
      const encoder = await ort.InferenceSession.create(ENCODER, options)
      const decoder = await ort.InferenceSession.create(DECODER, options)
      const meta = encoder.inputMetadata[0]
      const shape = meta && 'shape' in meta ? meta.shape : []
      const layout = shape.length === 4 ? 'chw' : 'hwc'
      const square = layout === 'chw' || (shape.length === 3 && shape[0] === SIZE && shape[1] === SIZE)
      log(`sam: loaded (encoder ${encoder.inputNames[0]} [${shape.join(',')}] → ${layout}${square ? ', square' : ''})`)
      return { encoder, decoder, layout, square }
    } catch (err) {
      log(`sam: failed to load (${String(err).slice(0, 160)})`)
      return null
    }
  })()
  return samPromise
}

const work = document.createElement('canvas')

/** The crop as the encoder wants it, and the scale from crop pixels to the 1024 frame. */
function toInput(image: HTMLCanvasElement, { layout, square }: Sam): { tensor: ort.Tensor; scale: number } {
  const scale = SIZE / Math.max(image.width, image.height)
  const w = Math.round(image.width * scale)
  const h = Math.round(image.height * scale)
  const cw = square ? SIZE : w
  const ch = square ? SIZE : h
  work.width = cw
  work.height = ch
  const ctx = work.getContext('2d', { willReadFrequently: true })!
  ctx.clearRect(0, 0, cw, ch)
  ctx.drawImage(image, 0, 0, w, h)
  const rgba = ctx.getImageData(0, 0, cw, ch).data
  if (layout === 'hwc') {
    const data = new Float32Array(cw * ch * 3)
    for (let i = 0; i < cw * ch; i++) {
      data[i * 3] = rgba[i * 4]
      data[i * 3 + 1] = rgba[i * 4 + 1]
      data[i * 3 + 2] = rgba[i * 4 + 2]
    }
    return { tensor: new ort.Tensor('float32', data, [ch, cw, 3]), scale }
  }
  // Normalized, zero-padded to the bottom right, channels first.
  const plane = SIZE * SIZE
  const data = new Float32Array(3 * plane)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * SIZE + x
      for (let c = 0; c < 3; c++) data[c * plane + i] = (rgba[i * 4 + c] - MEAN[c]) / STD[c]
    }
  }
  return { tensor: new ort.Tensor('float32', data, [1, 3, SIZE, SIZE]), scale }
}

export interface Prompt {
  /** Box around the person, in crop pixels. */
  box: { x1: number; y1: number; x2: number; y2: number }
  /** Points on this person (their face), in crop pixels. */
  include: { x: number; y: number }[]
  /** Points on other people, in crop pixels. */
  exclude: { x: number; y: number }[]
}

/**
 * Outline of one person in `crop`, as a white-on-transparent canvas the size
 * of the crop; null when SAM is unavailable or found nothing.
 */
export async function samOutline(crop: HTMLCanvasElement, prompt: Prompt, log: (line: string) => void): Promise<HTMLCanvasElement | null> {
  const sam = await getSam(log)
  if (!sam) return null
  try {
    const started = performance.now()
    const { tensor, scale } = toInput(crop, sam)
    const encoded = await sam.encoder.run({ [sam.encoder.inputNames[0]]: tensor })
    const embeddings = encoded[sam.encoder.outputNames[0]]
    const encodedAt = performance.now()

    // SAM's prompt format: box corners are labels 2 and 3, a point on the
    // person is 1, a point on someone else is 0. Coordinates in the 1024 frame.
    const b = prompt.box
    const pts: [number, number, number][] = [
      [b.x1, b.y1, 2],
      [b.x2, b.y2, 3],
      ...prompt.include.map((p): [number, number, number] => [p.x, p.y, 1]),
      ...prompt.exclude.map((p): [number, number, number] => [p.x, p.y, 0]),
    ]
    const out = await sam.decoder.run({
      image_embeddings: embeddings,
      point_coords: new ort.Tensor('float32', Float32Array.from(pts.flatMap(([x, y]) => [x * scale, y * scale])), [1, pts.length, 2]),
      point_labels: new ort.Tensor('float32', Float32Array.from(pts.map(([, , l]) => l)), [1, pts.length]),
      mask_input: new ort.Tensor('float32', new Float32Array(256 * 256), [1, 1, 256, 256]),
      has_mask_input: new ort.Tensor('float32', new Float32Array([0]), [1]),
      // Masks come back at this size: the crop's own.
      orig_im_size: new ort.Tensor('float32', new Float32Array([crop.height, crop.width]), [2]),
    })
    const masks = out.masks
    const score = (out.iou_predictions?.data as Float32Array | undefined)?.[0]
    const mask = toCanvas(masks.data as Float32Array, masks.dims[3], masks.dims[2])
    log(
      `  sam: ${pts.length} points, score ${score?.toFixed(2) ?? '?'}, encode ${Math.round(encodedAt - started)} ms, decode ${Math.round(performance.now() - encodedAt)} ms${mask ? '' : ', empty'}`,
    )
    return mask
  } catch (err) {
    log(`  sam failed (${String(err).slice(0, 160)})`)
    return null
  }
}

/** Logits at crop size to a white-on-transparent mask; null if almost empty or almost everything. */
function toCanvas(logits: Float32Array, w: number, h: number): HTMLCanvasElement | null {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')!
  const img = ctx.createImageData(w, h)
  let count = 0
  for (let i = 0; i < w * h; i++) {
    if (logits[i] <= 0) continue
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = img.data[i * 4 + 3] = 255
    count++
  }
  const share = count / (w * h)
  if (share < 0.02 || share > 0.97) return null
  ctx.putImageData(img, 0, 0)
  return c
}
