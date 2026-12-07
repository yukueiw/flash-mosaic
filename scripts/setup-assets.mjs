// Puts the face-detection files in public/ so the app never loads code or
// models from a third-party CDN at runtime. Runs before `dev` and `build`.
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'

const WASM_SRC = 'node_modules/@mediapipe/tasks-vision/wasm'
const WASM_DST = 'public/mediapipe'
const MODEL_DIR = 'public/models'
const MODEL_FILE = `${MODEL_DIR}/blaze_face_short_range.tflite`
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite'

cpSync(WASM_SRC, WASM_DST, { recursive: true })
console.log('[assets] MediaPipe wasm copied')

if (existsSync(MODEL_FILE)) {
  console.log('[assets] face model already present')
} else {
  mkdirSync(MODEL_DIR, { recursive: true })
  try {
    const res = await fetch(MODEL_URL)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    writeFileSync(MODEL_FILE, Buffer.from(await res.arrayBuffer()))
    console.log('[assets] face model downloaded')
  } catch (err) {
    // Not fatal: the app falls back to whole-photo lighting without faces.
    console.warn(`[assets] could not download face model (${err.message}); face detection will be off`)
  }
}
