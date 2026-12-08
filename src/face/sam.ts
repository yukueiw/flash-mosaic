// SlimSAM (Apache-2.0; a pruned Segment Anything) run with ONNX Runtime Web.
// Given a box around one person, plus points on the people next to them, it
// cuts out that person far more cleanly than MagicTouch. Model and runtime are
// served from this site (see scripts/setup-assets.mjs); nothing is fetched
// from anywhere else.
import * as ort from 'onnxruntime-web/wasm'

const ENCODER = '/models/slimsam_encoder.onnx'
const DECODER = '/models/slimsam_decoder.onnx'
const SIZE = 1024
const MEAN = [0.485, 0.456, 0.406]
const STD = [0.229, 0.224, 0.225]

interface Sam {
  encoder: ort.InferenceSession
  decoder: ort.InferenceSession
}

let samPromise: Promise<Sam | null> | null = null
let lastError = ''

export function samStatus(): string {
  return lastError
}

function getSam(log: (line: string) => void): Promise<Sam | null> {
  samPromise ??= (async () => {
    try {
      // Single thread: threads need cross-origin isolation headers, and one
      // photo at a time does not need them.
      ort.env.wasm.numThreads = 1
      ort.env.wasm.wasmPaths = { wasm: '/ort/ort-wasm-simd-threaded.wasm' }
      const options: ort.InferenceSession.SessionOptions = { executionProviders: ['wasm'] }
      const encoder = await ort.InferenceSession.create(ENCODER, options)
      const decoder = await ort.InferenceSession.create(DECODER, options)
      log(`sam: loaded (encoder in ${encoder.inputNames.join(',')} out ${encoder.outputNames.join(',')}; decoder in ${decoder.inputNames.join(',')} out ${decoder.outputNames.join(',')})`)
      return { encoder, decoder }
    } catch (err) {
      lastError = String(err).slice(0, 160)
      log(`sam: failed to load (${lastError})`)
      return null
    }
  })()
  return samPromise
}

const work = document.createElement('canvas')

/** The picture as SAM wants it: longest side 1024, normalized, padded, CHW. */
function toPixels(image: HTMLCanvasElement): { tensor: ort.Tensor; scale: number } {
  const scale = SIZE / Math.max(image.width, image.height)
  const w = Math.round(image.width * scale)
  const h = Math.round(image.height * scale)
  work.width = SIZE
  work.height = SIZE
  const ctx = work.getContext('2d', { willReadFrequently: true })!
  ctx.clearRect(0, 0, SIZE, SIZE)
  ctx.drawImage(image, 0, 0, w, h)
  const rgba = ctx.getImageData(0, 0, SIZE, SIZE).data
  const data = new Float32Array(3 * SIZE * SIZE)
  const plane = SIZE * SIZE
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * SIZE + x
      for (let c = 0; c < 3; c++) data[c * plane + i] = (rgba[i * 4 + c] / 255 - MEAN[c]) / STD[c]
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
    const { tensor, scale } = toPixels(crop)
    const encoded = await sam.encoder.run({ [sam.encoder.inputNames[0]]: tensor })

    // Points in the 1024 frame. Boxes go in as SAM's two corner points (labels
    // 2 and 3) unless this export takes boxes separately.
    const takesBoxes = sam.decoder.inputNames.includes('input_boxes')
    const pts: [number, number, number][] = []
    if (!takesBoxes) {
      pts.push([prompt.box.x1, prompt.box.y1, 2], [prompt.box.x2, prompt.box.y2, 3])
    }
    for (const p of prompt.include) pts.push([p.x, p.y, 1])
    for (const p of prompt.exclude) pts.push([p.x, p.y, 0])
    if (pts.length === 0) pts.push([(prompt.box.x1 + prompt.box.x2) / 2, (prompt.box.y1 + prompt.box.y2) / 2, 1])

    const feeds: Record<string, ort.Tensor> = {}
    for (const name of sam.decoder.inputNames) {
      if (name === 'input_points') {
        feeds[name] = new ort.Tensor('float32', Float32Array.from(pts.flatMap(([x, y]) => [x * scale, y * scale])), [1, 1, pts.length, 2])
      } else if (name === 'input_labels') {
        feeds[name] = new ort.Tensor('int64', BigInt64Array.from(pts.map(([, , l]) => BigInt(l))), [1, 1, pts.length])
      } else if (name === 'input_boxes') {
        const b = prompt.box
        feeds[name] = new ort.Tensor('float32', Float32Array.from([b.x1, b.y1, b.x2, b.y2].map((v) => v * scale)), [1, 1, 4])
      } else if (encoded[name]) {
        feeds[name] = encoded[name]
      } else {
        throw new Error(`decoder wants ${name}, which the encoder does not give`)
      }
    }
    const out = await sam.decoder.run(feeds)
    const masks = out.pred_masks ?? out[sam.decoder.outputNames.find((n) => out[n].dims.length >= 4) ?? '']
    const scores = out.iou_scores ?? out[sam.decoder.outputNames.find((n) => n !== 'pred_masks') ?? '']
    if (!masks) throw new Error('no masks in the output')

    // Masks are [.., k, mh, mw] logits over the padded 1024 square; take the
    // candidate SAM itself rates best.
    const dims = masks.dims
    const mh = dims[dims.length - 2]
    const mw = dims[dims.length - 1]
    const k = dims[dims.length - 3] ?? 1
    const s = scores ? (scores.data as Float32Array) : new Float32Array(k)
    let best = 0
    for (let i = 1; i < k; i++) if (s[i] > s[best]) best = i
    const logits = (masks.data as Float32Array).subarray(best * mh * mw, (best + 1) * mh * mw)

    const mask = toCanvas(logits, mw, mh, (crop.width * scale) / SIZE, (crop.height * scale) / SIZE, crop.width, crop.height)
    log(`  sam: ${pts.length} points, score ${s[best]?.toFixed(2) ?? '?'}, ${Math.round(performance.now() - started)} ms`)
    return mask
  } catch (err) {
    log(`  sam failed (${String(err).slice(0, 160)})`)
    return null
  }
}

/**
 * Low-res logits to a crop-sized mask: scale up smoothly, then cut at 50%, so
 * edges follow the curve instead of showing the model's grid.
 */
function toCanvas(logits: Float32Array, mw: number, mh: number, fx: number, fy: number, cw: number, ch: number): HTMLCanvasElement | null {
  const small = document.createElement('canvas')
  small.width = mw
  small.height = mh
  const sctx = small.getContext('2d')!
  const img = sctx.createImageData(mw, mh)
  for (let i = 0; i < logits.length; i++) {
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = 255
    img.data[i * 4 + 3] = Math.round(255 / (1 + Math.exp(-logits[i])))
  }
  sctx.putImageData(img, 0, 0)

  const big = document.createElement('canvas')
  big.width = cw
  big.height = ch
  const ctx = big.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  // Only the part of the square the crop filled (the rest is padding).
  ctx.drawImage(small, 0, 0, mw * fx, mh * fy, 0, 0, cw, ch)
  const px = ctx.getImageData(0, 0, cw, ch)
  let count = 0
  for (let i = 3; i < px.data.length; i += 4) {
    const on = px.data[i] >= 128
    px.data[i] = on ? 255 : 0
    if (on) count++
  }
  const share = count / (cw * ch)
  if (share < 0.02 || share > 0.97) return null
  ctx.putImageData(px, 0, 0)
  return big
}
