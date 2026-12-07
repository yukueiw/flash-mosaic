import { FaceDetector, FilesetResolver } from '@mediapipe/tasks-vision'
import type { FaceBox } from '../engine/renderer'

// Files are served from our own site (see scripts/setup-assets.mjs). Nothing
// about the photo is sent anywhere; detection runs in the browser.
const WASM_PATH = '/mediapipe'
const MODEL_PATH = '/models/blaze_face_short_range.tflite'

let detectorPromise: Promise<FaceDetector | null> | null = null

function getDetector(): Promise<FaceDetector | null> {
  detectorPromise ??= (async () => {
    try {
      const fileset = await FilesetResolver.forVisionTasks(WASM_PATH)
      return await FaceDetector.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL_PATH },
        runningMode: 'IMAGE',
        minDetectionConfidence: 0.5,
      })
    } catch (err) {
      console.warn('Face detection unavailable:', err)
      return null
    }
  })()
  return detectorPromise
}

/** Returns face boxes in 0..1 coordinates, or null if detection is unavailable. */
export async function detectFaces(
  image: HTMLCanvasElement | ImageBitmap,
  width: number,
  height: number,
): Promise<FaceBox[] | null> {
  const detector = await getDetector()
  if (!detector) return null
  const result = detector.detect(image)
  return result.detections
    .map((d) => d.boundingBox)
    .filter((b): b is NonNullable<typeof b> => !!b)
    .map((b) => ({
      x: b.originX / width,
      y: b.originY / height,
      width: b.width / width,
      height: b.height / height,
    }))
}
