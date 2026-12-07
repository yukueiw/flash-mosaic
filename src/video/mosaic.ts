import type { FaceBox } from '../engine/renderer'

// Cover hair, ears and chin too, not just the detector's tight box.
const PAD = 0.3
// Blocks across a face. Fewer = harder to recognise.
const BLOCKS_ACROSS = 8
const MIN_BLOCK_PX = 6

const small = document.createElement('canvas')
const smallCtx = small.getContext('2d')!

/** Pixelates each face box on the canvas in place. Boxes are in 0..1 coords. */
export function pixelate(ctx: CanvasRenderingContext2D, boxes: FaceBox[]) {
  const { width: W, height: H } = ctx.canvas
  for (const b of boxes) {
    const x = Math.max(0, Math.floor((b.x - b.width * PAD) * W))
    const y = Math.max(0, Math.floor((b.y - b.height * PAD) * H))
    const x2 = Math.min(W, Math.ceil((b.x + b.width * (1 + PAD)) * W))
    const y2 = Math.min(H, Math.ceil((b.y + b.height * (1 + PAD)) * H))
    const w = x2 - x
    const h = y2 - y
    if (w < 2 || h < 2) continue

    const block = Math.max(MIN_BLOCK_PX, w / BLOCKS_ACROSS)
    const cols = Math.max(1, Math.round(w / block))
    const rows = Math.max(1, Math.round(h / block))
    small.width = cols
    small.height = rows
    smallCtx.imageSmoothingEnabled = true
    smallCtx.drawImage(ctx.canvas, x, y, w, h, 0, 0, cols, rows)
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(small, 0, 0, cols, rows, x, y, w, h)
    ctx.imageSmoothingEnabled = true
  }
}
