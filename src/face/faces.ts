import type { FaceBox } from '../engine/renderer'

export interface Face extends FaceBox {
  id: number
  /** Found by the detector, or marked by hand. */
  source: 'auto' | 'manual'
}

let nextId = 1
export const newFaceId = () => nextId++
