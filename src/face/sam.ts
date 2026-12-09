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

type Pt = [number, number, number]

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
// The last crop's encoding: people sharing a crop are encoded once.
let lastCrop: { key: string; embeddings: ort.Tensor; scale: number; guide: Float32Array } | null = null

export async function samOutline(
  crop: HTMLCanvasElement,
  prompt: Prompt,
  log: (line: string) => void,
  /** Same key as the previous call: the crop is unchanged, reuse its encoding. */
  key = '',
): Promise<SamMask | null> {
  const sam = await getSam(log)
  if (!sam) return null
  try {
    const started = performance.now()
    let shared = key && lastCrop?.key === key ? lastCrop : null
    if (!shared) {
      const { tensor, scale } = toInput(crop, sam)
      const encoded = await sam.encoder.run({ [sam.encoder.inputNames[0]]: tensor })
      shared = { key, embeddings: encoded[sam.encoder.outputNames[0]], scale, guide: grayOf(crop) }
      // Free the previous crop's encoding before keeping a new one.
      if (lastCrop && lastCrop !== shared) lastCrop.embeddings.dispose()
      lastCrop = key ? shared : null
    }
    const { embeddings, scale, guide } = shared
    const encodedAt = performance.now()

    // SAM's prompt format: box corners are labels 2 and 3, a point on the
    // person is 1, a point on someone else is 0. Coordinates in the 1024 frame.
    // The decoder is cheap next to the encoder, so try a few prompts and keep
    // the best: a face point can pull SAM to "just the head", and points on
    // others can bite into this person where they overlap.
    const b = prompt.box
    const corners: Pt[] = [
      [b.x1, b.y1, 2],
      [b.x2, b.y2, 3],
    ]
    const inc = prompt.include.map((p): Pt => [p.x, p.y, 1])
    const exc = prompt.exclude.map((p): Pt => [p.x, p.y, 0])
    const variants: [string, Pt[]][] = [
      ['box', corners],
      ['box-others', [...corners, ...exc]],
      ['box-face-others', [...corners, ...inc, ...exc]],
      ['box-face', [...corners, ...inc]],
    ]
    const tried = new Set<string>()
    const boxArea = Math.max(1, (b.x2 - b.x1) * (b.y2 - b.y1))
    // Variants are ranked on the plain mask; only the winner is refined and
    // drawn, which keeps memory low (each full-size buffer is a few MB).
    let best: { name: string; rank: number; w: number; h: number } | null = null
    const notes: string[] = []
    for (const [name, pts] of variants) {
      const key = JSON.stringify(pts)
      if (tried.has(key)) continue
      tried.add(key)
      const out = await sam.decoder.run({
        image_embeddings: embeddings,
        point_coords: new ort.Tensor('float32', Float32Array.from(pts.flatMap(([x, y]) => [x * scale, y * scale])), [1, pts.length, 2]),
        point_labels: new ort.Tensor('float32', Float32Array.from(pts.map(([, , l]) => l)), [1, pts.length]),
        mask_input: new ort.Tensor('float32', new Float32Array(256 * 256), [1, 1, 256, 256]),
        has_mask_input: new ort.Tensor('float32', new Float32Array([0]), [1]),
        // Masks come back at this size: the crop's own.
        orig_im_size: new ort.Tensor('float32', new Float32Array([crop.height, crop.width]), [2]),
      })
      const score = (out.iou_predictions?.data as Float32Array | undefined)?.[0] ?? 0
      const mw = out.masks.dims[3]
      const mh = out.masks.dims[2]
      // Where SAM is unsure its logits flicker around zero in a fine grid,
      // which shows as dotted holes; averaging over a small window removes them.
      const smoothed = smooth(out.masks.data as Float32Array, mw, mh, 3, buf('cand', mw * mh))
      const made = measure(smoothed, mw, mh, b)
      if (!made) {
        for (const t of Object.values(out)) t.dispose()
        notes.push(`${name} empty`)
        continue
      }
      // A person fills a good part of their own box; a mask covering only a
      // corner of it (a head, a hand) is the wrong answer however sure SAM is.
      const fill = made.inBox / boxArea
      // A mask that covers someone else's prompt points has grabbed that
      // person instead (boxes of people close together overlap).
      const grabbed = prompt.exclude.filter((p) => made.covers(p.x, p.y)).length
      // People fill about half their box or more; below that, rank down in proportion.
      // A mask that misses the point given on this person is about someone else.
      const missed = prompt.include.filter((p) => !made.covers(p.x, p.y)).length
      const rank = score * Math.min(1, fill / 0.5) * 0.4 ** grabbed * 0.3 ** missed
      notes.push(`${name} ${score.toFixed(2)}/${Math.round(fill * 100)}%${grabbed ? ` ×${grabbed}` : ''}${missed ? ' missed' : ''}`)
      if (!best || rank > best.rank) {
        best = { name, rank, w: mw, h: mh }
        buf('best', mw * mh).set(smoothed)
      }
      for (const t of Object.values(out)) t.dispose()
    }
    log(`  sam: encode ${Math.round(encodedAt - started)} ms, ${notes.join(', ')} → ${best?.name ?? 'none'}`)
    if (!best) return null
    const n = best.w * best.h
    // SAM's mask is worked out at a quarter of this size; let the photo's own
    // edges decide where the line falls (guided filter), so it hugs the person.
    const final = guide.length === n ? refine(guide, buf('best', n), best.w, best.h) : buf('best', n)
    return toMask(final, best.w, best.h)
  } catch (err) {
    log(`  sam failed (${String(err).slice(0, 160)})`)
    return null
  }
}

// Scratch buffers reused across people: SAM masks are crop-sized (about a
// million values), and allocating a dozen per person ran iPhone Safari out of memory.
const pool = new Map<string, Float32Array>()
function buf(slot: string, n: number): Float32Array {
  let b = pool.get(slot)
  if (!b || b.length !== n) pool.set(slot, (b = new Float32Array(n)))
  return b
}

/** How much of the mask is in the person's box, and a lookup; null if almost empty or almost everything. */
function measure(logits: Float32Array, w: number, h: number, box: Prompt['box']): { inBox: number; covers: (x: number, y: number) => boolean } | null {
  let count = 0
  let inBox = 0
  for (let y = 0; y < h; y++) {
    const rowIn = y >= box.y1 && y <= box.y2
    for (let x = 0; x < w; x++) {
      if (logits[y * w + x] <= 0) continue
      count++
      if (rowIn && x >= box.x1 && x <= box.x2) inBox++
    }
  }
  // Judge emptiness against the person's own box: a far-away person in a
  // shared crop covers well under 2% of the whole crop.
  const boxArea = Math.max(1, (box.x2 - box.x1) * (box.y2 - box.y1))
  if (inBox < boxArea * 0.05 || count > w * h * 0.97) return null
  const covers = (x: number, y: number) => {
    const px = Math.round(x)
    const py = Math.round(y)
    return px >= 0 && py >= 0 && px < w && py < h && logits[py * w + px] > 0
  }
  return { inBox, covers }
}

/**
 * Logits to a white-on-transparent canvas just big enough for the mask, and
 * where it sits in the crop: a small person in a big shared crop keeps a
 * small canvas, not a crop-sized one (canvas memory is tight on iPhone).
 */
function toMask(logits: Float32Array, w: number, h: number): SamMask {
  let x1 = w
  let y1 = h
  let x2 = -1
  let y2 = -1
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (logits[y * w + x] <= 0) continue
      if (x < x1) x1 = x
      if (x > x2) x2 = x
      if (y < y1) y1 = y
      if (y > y2) y2 = y
    }
  }
  // A few pixels of margin: the drawing grows the shape slightly.
  const m = 3
  x1 = Math.max(0, x1 - m)
  y1 = Math.max(0, y1 - m)
  x2 = Math.min(w - 1, x2 + m)
  y2 = Math.min(h - 1, y2 + m)
  const cw = Math.max(1, x2 - x1 + 1)
  const ch = Math.max(1, y2 - y1 + 1)
  const c = document.createElement('canvas')
  c.width = cw
  c.height = ch
  const ctx = c.getContext('2d')!
  const img = ctx.createImageData(cw, ch)
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      if (logits[(y + y1) * w + x + x1] > 0) {
        const i = (y * cw + x) * 4
        img.data[i] = img.data[i + 1] = img.data[i + 2] = img.data[i + 3] = 255
      }
    }
  }
  ctx.putImageData(img, 0, 0)
  return { canvas: c, x: x1 / w, y: y1 / h, width: cw / w, height: ch / h }
}

/** A mask canvas and where it sits in the crop (0..1). */
export interface SamMask {
  canvas: HTMLCanvasElement
  x: number
  y: number
  width: number
  height: number
}

/** Box blur of radius r, horizontal then vertical. */
function smooth(src: Float32Array, w: number, h: number, r: number, out: Float32Array = new Float32Array(src.length)): Float32Array {
  const tmp = buf('smooth-tmp', src.length)
  const n = 2 * r + 1
  for (let y = 0; y < h; y++) {
    const row = y * w
    let sum = 0
    for (let x = -r; x <= r; x++) sum += src[row + Math.min(w - 1, Math.max(0, x))]
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / n
      sum += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)]
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0
    for (let y = -r; y <= r; y++) sum += tmp[Math.min(h - 1, Math.max(0, y)) * w + x]
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / n
      sum += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x]
    }
  }
  return out
}

// The whole photo's encoding, kept for taps on the same photo.
const wholeCache = new WeakMap<HTMLCanvasElement, { embeddings: ort.Tensor; scale: number; w: number; h: number }>()

/**
 * Where the person under a tap is: the box (0..1 image coords) around the
 * part of SAM's mask that touches the tap; null if nothing is there.
 * Rough on purpose: the box is then outlined properly from a close crop.
 */
export async function samPersonAt(
  image: HTMLCanvasElement,
  x: number,
  y: number,
  log: (line: string) => void,
): Promise<{ x: number; y: number; width: number; height: number } | null> {
  const sam = await getSam(log)
  if (!sam) return null
  try {
    let whole = wholeCache.get(image)
    if (!whole) {
      const { tensor, scale } = toInput(image, sam)
      const encoded = await sam.encoder.run({ [sam.encoder.inputNames[0]]: tensor })
      whole = {
        embeddings: encoded[sam.encoder.outputNames[0]],
        scale,
        w: Math.round(image.width * scale),
        h: Math.round(image.height * scale),
      }
      wholeCache.set(image, whole)
    }
    const { w, h, scale } = whole
    const tx = x * image.width * scale
    const ty = y * image.height * scale
    // Box (0..1) of the mask patch touching the tap, for the given extra prompt points.
    const regionFor = async (extra: number[], labels: number[]) => {
      const out = await sam.decoder.run({
        image_embeddings: whole.embeddings,
        point_coords: new ort.Tensor('float32', Float32Array.from([tx, ty, ...extra]), [1, 1 + labels.length, 2]),
        point_labels: new ort.Tensor('float32', Float32Array.from([1, ...labels]), [1, 1 + labels.length]),
        mask_input: new ort.Tensor('float32', new Float32Array(256 * 256), [1, 1, 256, 256]),
        has_mask_input: new ort.Tensor('float32', new Float32Array([0]), [1]),
        orig_im_size: new ort.Tensor('float32', new Float32Array([h, w]), [2]),
      })
      return patchBox(smooth(out.masks.data as Float32Array, out.masks.dims[3], out.masks.dims[2], 2), out.masks.dims[3], out.masks.dims[2], x, y)
    }
    // A single point often gets just the part tapped (a shirt, a face). Ask
    // again with a box a bit bigger than what came back: SAM then tends to
    // take the whole thing. Stop when it stops growing.
    let box = await regionFor([0, 0], [-1])
    if (!box) {
      log(`tap at ${Math.round(x * 100)}%,${Math.round(y * 100)}%: nothing there`)
      return null
    }
    for (let round = 0; round < 3; round++) {
      const g = 0.25
      const bx1 = Math.max(0, box.x - box.width * g) * w
      const by1 = Math.max(0, box.y - box.height * g) * h
      const bx2 = Math.min(1, box.x + box.width * (1 + g)) * w
      const by2 = Math.min(1, box.y + box.height * (1 + g)) * h
      const grown = await regionFor([bx1, by1, bx2, by2], [2, 3])
      if (!grown || grown.width * grown.height <= box.width * box.height * 1.15) break
      box = grown
    }
    log(`tap at ${Math.round(x * 100)}%,${Math.round(y * 100)}%: found ${Math.round(box.width * 100)}×${Math.round(box.height * 100)}%`)
    return box
  } catch (err) {
    log(`tap failed (${String(err).slice(0, 160)})`)
    return null
  }
}

/** The crop as brightness 0..1, the guide for edge refinement. */
function grayOf(image: HTMLCanvasElement): Float32Array {
  const data = image.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, image.width, image.height).data
  const out = new Float32Array(image.width * image.height)
  for (let i = 0; i < out.length; i++) out[i] = (data[i * 4] * 0.299 + data[i * 4 + 1] * 0.587 + data[i * 4 + 2] * 0.114) / 255
  return out
}

/**
 * Guided filter (He et al.): the mask follows edges in the photo within a
 * few pixels. Takes and returns logits (cut at 0).
 */
function refine(guide: Float32Array, logits: Float32Array, w: number, h: number): Float32Array {
  const n = w * h
  const r = Math.max(2, Math.round(Math.max(w, h) / 128))
  const eps = 0.005
  const p = buf('g-p', n)
  const ii = buf('g-ii', n)
  const ip = buf('g-ip', n)
  for (let i = 0; i < n; i++) {
    p[i] = 1 / (1 + Math.exp(-logits[i]))
    ii[i] = guide[i] * guide[i]
    ip[i] = guide[i] * p[i]
  }
  const mI = smooth(guide, w, h, r, buf('g-mI', n))
  const mP = smooth(p, w, h, r, buf('g-mP', n))
  const mII = smooth(ii, w, h, r, buf('g-mII', n))
  const mIP = smooth(ip, w, h, r, buf('g-mIP', n))
  // The inputs are no longer needed: reuse them for a and b.
  const a = p
  const b = ii
  for (let i = 0; i < n; i++) {
    const v = mII[i] - mI[i] * mI[i]
    a[i] = (mIP[i] - mI[i] * mP[i]) / (v + eps)
    b[i] = mP[i] - a[i] * mI[i]
  }
  const mA = smooth(a, w, h, r, buf('g-mA', n))
  const mB = smooth(b, w, h, r, buf('g-mB', n))
  const out = buf('g-out', n)
  for (let i = 0; i < n; i++) out[i] = mA[i] * guide[i] + mB[i] - 0.5
  return out
}

/** Box (0..1) of the mask patch connected to the point (0..1); null if the point is outside the mask. */
function patchBox(logits: Float32Array, mw: number, mh: number, x: number, y: number) {
  const sx = Math.min(mw - 1, Math.max(0, Math.round(x * mw)))
  const sy = Math.min(mh - 1, Math.max(0, Math.round(y * mh)))
  if (logits[sy * mw + sx] <= 0) return null
  const seen = new Uint8Array(mw * mh)
  const stack = [sy * mw + sx]
  seen[stack[0]] = 1
  let x1 = sx
  let x2 = sx
  let y1 = sy
  let y2 = sy
  while (stack.length > 0) {
    const i = stack.pop()!
    const px = i % mw
    const py = (i - px) / mw
    if (px < x1) x1 = px
    if (px > x2) x2 = px
    if (py < y1) y1 = py
    if (py > y2) y2 = py
    for (const j of [px > 0 ? i - 1 : -1, px < mw - 1 ? i + 1 : -1, py > 0 ? i - mw : -1, py < mh - 1 ? i + mw : -1]) {
      if (j >= 0 && !seen[j] && logits[j] > 0) {
        seen[j] = 1
        stack.push(j)
      }
    }
  }
  return { x: x1 / mw, y: y1 / mh, width: (x2 - x1 + 1) / mw, height: (y2 - y1 + 1) / mh }
}
