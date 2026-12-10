// Downloading the AI models with a progress bar, and keeping them on the
// phone. Model loaders fetch these files themselves without telling us how
// far along they are, so we fetch them first, counting bytes, into the same
// cache the service worker (public/sw.js) serves from; the loaders then get
// them from there at once.

const CACHE = 'lightmask-v1'

/** Model files for each feature, served from this site. */
export const MODEL_SETS = {
  // Face and people finding: photos and video.
  find: [
    '/mediapipe/vision_wasm_internal.js',
    '/mediapipe/vision_wasm_internal.wasm',
    '/models/blaze_face_short_range.tflite',
    '/models/blaze_face_full_range.tflite',
    '/models/efficientdet_lite0.tflite',
    '/models/efficientdet_lite2.tflite',
  ],
  // Photo colour silhouettes (MobileSAM on ONNX Runtime).
  photoSilhouette: ['/ort/ort-wasm-simd-threaded.wasm', '/models/mobilesam_encoder.onnx', '/models/mobilesam_decoder.onnx'],
  // Video colour silhouettes.
  videoSilhouette: ['/models/pose_landmarker_full.task', '/models/selfie_multiclass_256x256.tflite'],
}
export const ALL_MODELS = [...MODEL_SETS.find, ...MODEL_SETS.photoSilhouette, ...MODEL_SETS.videoSilhouette]

export interface Progress {
  loaded: number
  /** 0 until the sizes are known. */
  total: number
}

async function openCache(): Promise<Cache | null> {
  try {
    return 'caches' in window ? await caches.open(CACHE) : null
  } catch {
    return null // private browsing, storage off
  }
}

/** The files not yet on the phone. */
export async function missing(urls: string[]): Promise<string[]> {
  const cache = await openCache()
  if (!cache) return urls
  const out: string[] = []
  for (const u of urls) if (!(await cache.match(u))) out.push(u)
  return out
}

// One download per file at a time, shared by everyone who asks.
const inFlight = new Map<string, Promise<void>>()

/**
 * Makes sure the files are on the phone, reporting bytes as they arrive.
 * Resolves when all are done; files already cached cost nothing. Without
 * storage (private browsing) it still downloads, so the browser's own cache
 * serves the loaders.
 */
export async function ensureModels(urls: string[], onProgress?: (p: Progress) => void): Promise<void> {
  const todo = await missing(urls)
  if (todo.length === 0) {
    onProgress?.({ loaded: 1, total: 1 })
    return
  }
  const cache = await openCache()
  const sizes = new Map<string, number>()
  const got = new Map<string, number>()
  const report = () => {
    const total = [...sizes.values()].reduce((a, b) => a + b, 0)
    const loaded = [...got.values()].reduce((a, b) => a + b, 0)
    onProgress?.({ loaded, total: sizes.size === todo.length ? total : 0 })
  }
  await Promise.all(
    todo.map((url) => {
      let job = inFlight.get(url)
      if (!job) {
        job = (async () => {
          const res = await fetch(url)
          if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`)
          sizes.set(url, Number(res.headers.get('content-length')) || 0)
          report()
          const reader = res.body.getReader()
          const parts: Uint8Array[] = []
          let n = 0
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            parts.push(value)
            n += value.length
            got.set(url, n)
            report()
          }
          if (cache) {
            const type = res.headers.get('content-type') ?? 'application/octet-stream'
            await cache.put(url, new Response(new Blob(parts as BlobPart[], { type }), { headers: { 'content-type': type } }))
          }
        })().finally(() => inFlight.delete(url))
        inFlight.set(url, job)
      } else {
        // Someone else is downloading it: count it as done when it is.
        sizes.set(url, 0)
        job.then(() => report(), () => undefined)
      }
      return job
    }),
  )
  onProgress?.({ loaded: 1, total: 1 })
}

/** "12 / 48 MB" or "34%" style text for a progress line. */
export function progressText(p: Progress): string {
  if (!p.total) return p.loaded ? `${(p.loaded / 1e6).toFixed(0)} MB` : '準備中'
  return `${Math.floor((p.loaded / p.total) * 100)}%（${(p.loaded / 1e6).toFixed(0)} / ${(p.total / 1e6).toFixed(0)} MB）`
}
