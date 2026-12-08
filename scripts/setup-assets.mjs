// Puts the detection files in public/ so the app never loads code or models
// from a third-party CDN at runtime. Runs before `dev` and `build`.
// All models are Google MediaPipe models under Apache-2.0.
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'

const WASM_SRC = 'node_modules/@mediapipe/tasks-vision/wasm'
const WASM_DST = 'public/mediapipe'
const MODEL_DIR = 'public/models'

const MODELS = [
  {
    // Faces close to the camera (selfies). Used for photos and as a fallback.
    file: 'blaze_face_short_range.tflite',
    url: 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite',
  },
  {
    // Faces up to about 5 m away (back camera). Used for video.
    file: 'blaze_face_full_range.tflite',
    url: 'https://huggingface.co/litert-community/MediaPipe-FaceDetector-BlazeFace-Full-Range/resolve/main/blaze_face_full_range.tflite',
  },
  {
    // Cuts out one person, kept apart from the people around them, for the silhouette style.
    file: 'interactive_segmentation.task',
    url: 'https://storage.googleapis.com/mediapipe-models/interactive_segmenter_v2/magic_touch/int8/1/interactive_segmentation.task',
  },
  {
    // The first version of the same model, used if the one above is missing.
    file: 'magic_touch.tflite',
    url: 'https://storage.googleapis.com/mediapipe-models/interactive_segmenter/magic_touch/float32/1/magic_touch.tflite',
  },
  {
    // A larger people model, for photos: finds people in odd poses (kneeling,
    // lying down, back to the camera) that the small one misses.
    file: 'efficientdet_lite2.tflite',
    url: 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite2/float16/1/efficientdet_lite2.tflite',
  },
  {
    // Whole people, for side views, backs and people too far for a face model.
    file: 'efficientdet_lite0.tflite',
    url: 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite',
  },
]

cpSync(WASM_SRC, WASM_DST, { recursive: true })
console.log('[assets] MediaPipe wasm copied')
mkdirSync(MODEL_DIR, { recursive: true })

for (const { file, url } of MODELS) {
  const path = `${MODEL_DIR}/${file}`
  if (existsSync(path)) {
    console.log(`[assets] ${file} already present`)
    continue
  }
  try {
    const res = await fetch(url)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const bytes = Buffer.from(await res.arrayBuffer())
    // Models are binary and large; an error page is small text or HTML.
    const head = bytes.subarray(0, 64).toString('latin1').trimStart()
    if (bytes.length < 100_000 || head.startsWith('<') || head.startsWith('{')) {
      throw new Error(`not a model file (${bytes.length} bytes, starts "${head.slice(0, 20)}")`)
    }
    writeFileSync(path, bytes)
    console.log(`[assets] ${file} downloaded (${(bytes.length / 1e6).toFixed(1)} MB, starts ${JSON.stringify(bytes.subarray(0, 8).toString('latin1'))})`)
  } catch (err) {
    // Not fatal: the app works without the missing model, with weaker detection.
    console.warn(`[assets] could not download ${file} (${err.message})`)
  }
}
