// Puts the detection files in public/ so the app never loads code or models
// from a third-party CDN at runtime. Runs before `dev` and `build`.
// All models are Google MediaPipe models under Apache-2.0.
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'

const WASM_SRC = 'node_modules/@mediapipe/tasks-vision/wasm'
// ONNX Runtime Web (MIT), for SlimSAM. Served from here, never from its CDN.
const ORT_WASM = 'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm'
const ORT_DST = 'public/ort'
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
    // MobileSAM image encoder (Apache-2.0 weights; ViT-T, made for phones).
    // Cuts one person out of a box around them, with the decoder below.
    file: 'mobilesam_encoder.onnx',
    urls: [
      'https://huggingface.co/Acly/MobileSAM/resolve/main/mobile_sam_image_encoder.onnx',
      'https://huggingface.co/spaces/Akbartus/projects/resolve/main/mobilesam.encoder.onnx',
    ],
  },
  {
    // SAM's prompt and mask decoder in its official ONNX format, 8-bit (MIT repo).
    file: 'mobilesam_decoder.onnx',
    url: 'https://raw.githubusercontent.com/akbartus/MobileSAM-in-the-Browser/main/models/mobilesam.decoder.quant.onnx',
  },
  {
    // A larger people model, for photos: finds people in odd poses (kneeling,
    // lying down, back to the camera) that the small one misses.
    file: 'efficientdet_lite2.tflite',
    url: 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite2/float16/1/efficientdet_lite2.tflite',
  },
  {
    // MediaPipe pose landmarker (Apache-2.0), full model: whole-body masks,
    // one per person. Video colour silhouettes (test).
    file: 'pose_landmarker_full.task',
    url: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task',
  },
  {
    // Google's selfie multiclass segmenter (Apache-2.0): person pixels, fast
    // enough to run every frame. Video colour silhouettes (test).
    file: 'selfie_multiclass_256x256.tflite',
    url: 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite',
  },
  {
    // Whole people, for side views, backs and people too far for a face model.
    file: 'efficientdet_lite0.tflite',
    url: 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite',
  },
]

cpSync(WASM_SRC, WASM_DST, { recursive: true })
console.log('[assets] MediaPipe wasm copied')
mkdirSync(ORT_DST, { recursive: true })
cpSync(ORT_WASM, `${ORT_DST}/ort-wasm-simd-threaded.wasm`)
console.log('[assets] ONNX Runtime wasm copied')
mkdirSync(MODEL_DIR, { recursive: true })

for (const { file, url, urls } of MODELS) {
  const path = `${MODEL_DIR}/${file}`
  if (existsSync(path)) {
    console.log(`[assets] ${file} already present`)
    continue
  }
  // Mirrors are tried in order; the first real model file wins.
  for (const source of urls ?? [url]) {
    try {
      const res = await fetch(source)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const bytes = Buffer.from(await res.arrayBuffer())
      // Models are binary and large; an error page is small text or HTML.
      const head = bytes.subarray(0, 64).toString('latin1').trimStart()
      if (bytes.length < 100_000 || head.startsWith('<') || head.startsWith('{')) {
        throw new Error(`not a model file (${bytes.length} bytes, starts "${head.slice(0, 20)}")`)
      }
      writeFileSync(path, bytes)
      console.log(`[assets] ${file} downloaded from ${new URL(source).host} (${(bytes.length / 1e6).toFixed(1)} MB)`)
      break
    } catch (err) {
      // Not fatal: the app works without the missing model, with weaker detection.
      console.warn(`[assets] could not download ${file} from ${new URL(source).host} (${err.message})`)
    }
  }
}
