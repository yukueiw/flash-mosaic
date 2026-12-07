import type { EffectParams } from '../engine/effects'
import { FlashRenderer } from '../engine/renderer'
import { detectFaces } from '../face/detector'
import { readCaptureDate, withCaptureDate } from './exif'
import { baseName, loadBitmap, MAX_EDGE } from './image'

export const BATCH_LIMIT = 20

export interface BatchResult {
  files: File[]
  failed: string[]
}

/**
 * Applies one look to many photos, one at a time to keep memory low. Uses its
 * own hidden canvas so the photo on screen is untouched. Faces are found
 * automatically; hand-marked faces only apply to the photo being edited.
 */
export async function runBatch(
  inputs: File[],
  params: EffectParams,
  strength: number,
  suffix: string,
  onProgress: (done: number) => void,
): Promise<BatchResult> {
  const renderer = new FlashRenderer(document.createElement('canvas'))
  const limit = Math.min(MAX_EDGE, renderer.maxSize)
  const files: File[] = []
  const failed: string[] = []

  for (const [i, input] of inputs.entries()) {
    try {
      const bitmap = await loadBitmap(input, limit)
      renderer.setImage(bitmap, bitmap.width, bitmap.height)
      renderer.setFaces((await detectFaces(bitmap, bitmap.width, bitmap.height)) ?? [])
      bitmap.close()
      renderer.render(params, strength)
      const blob = await withCaptureDate(await renderer.toBlob(), await readCaptureDate(input))
      files.push(new File([blob], `${baseName(input)}_${suffix}.jpg`, { type: 'image/jpeg' }))
    } catch (err) {
      console.error(err)
      failed.push(input.name)
    }
    onProgress(i + 1)
  }
  renderer.dispose()
  return { files, failed }
}
