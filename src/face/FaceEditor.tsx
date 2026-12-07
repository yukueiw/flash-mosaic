import { useRef } from 'react'
import { newFaceId, type Face } from './faces'

interface Props {
  faces: Face[]
  /** Image width / height, so a new face comes out as an upright oval. */
  aspect: number
  onChange: (faces: Face[]) => void
  /** Called when a gesture ends (drag released or a face added), with the face it touched. */
  onCommit?: (face: Face) => void
}

type Drag = {
  id: number
  mode: 'move' | 'resize'
  startX: number
  startY: number
  start: Face
}

const MIN_SIZE = 0.03

/**
 * Circles over the photo for every face the filter will light. Tap empty space
 * to add one, drag to move, drag the corner dot to resize, × to remove.
 */
export function FaceEditor({ faces, aspect, onChange, onCommit }: Props) {
  const layerRef = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)

  const toUnit = (e: React.PointerEvent) => {
    const r = layerRef.current!.getBoundingClientRect()
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }
  }

  const addAt = (e: React.PointerEvent) => {
    if (e.target !== layerRef.current) return
    const p = toUnit(e)
    // About 15% of the shorter side, a little taller than wide like a face.
    const w = 0.15 * Math.min(1, 1 / aspect)
    const h = w * aspect * 1.25
    const face: Face = { id: newFaceId(), source: 'manual', x: p.x - w / 2, y: p.y - h / 2, width: w, height: h }
    onChange([...faces, face])
    onCommit?.(face)
  }

  const startDrag = (e: React.PointerEvent, face: Face, mode: Drag['mode']) => {
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    const p = toUnit(e)
    drag.current = { id: face.id, mode, startX: p.x, startY: p.y, start: face }
  }

  const moveDrag = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const p = toUnit(e)
    const dx = p.x - d.startX
    const dy = p.y - d.startY
    const s = d.start
    let next: Face
    if (d.mode === 'move') {
      next = { ...s, x: s.x + dx, y: s.y + dy }
    } else {
      // Resize around the center, keeping the oval's shape.
      const width = Math.max(MIN_SIZE, s.width + dx * 2)
      const k = width / s.width
      const height = s.height * k
      next = { ...s, width, height, x: s.x + (s.width - width) / 2, y: s.y + (s.height - height) / 2 }
    }
    onChange(faces.map((f) => (f.id === d.id ? next : f)))
  }

  const endDrag = () => {
    const d = drag.current
    drag.current = null
    const face = d && faces.find((f) => f.id === d.id)
    if (face) onCommit?.(face)
  }

  return (
    <div ref={layerRef} className="face-layer" onPointerDown={addAt}>
      {faces.map((f) => (
        <div
          key={f.id}
          className={`face ${f.source}`}
          style={{
            left: `${f.x * 100}%`,
            top: `${f.y * 100}%`,
            width: `${f.width * 100}%`,
            height: `${f.height * 100}%`,
          }}
          onPointerDown={(e) => startDrag(e, f, 'move')}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          <button
            className="face-remove"
            aria-label="移除這張臉"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onChange(faces.filter((x) => x.id !== f.id))}
          >
            ×
          </button>
          <span
            className="face-resize"
            aria-label="調整大小"
            onPointerDown={(e) => startDrag(e, f, 'resize')}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          />
        </div>
      ))}
    </div>
  )
}
