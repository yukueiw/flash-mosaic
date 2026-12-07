import { useCallback, useEffect, useRef, useState } from 'react'
import { FlashRenderer } from './engine/renderer'
import { detectFaces } from './face/detector'
import { FaceEditor } from './face/FaceEditor'
import { newFaceId, type Face } from './face/faces'
import { FILTERS, resolveParams } from './filters'
import './App.css'

// Phones run out of memory on very large textures; 4096 keeps a 12 MP photo whole.
const MAX_EDGE = 4096

type Detection = 'idle' | 'detecting' | 'done' | 'off'

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const rendererRef = useRef<FlashRenderer | null>(null)
  const fileNameRef = useRef('photo')

  const [hasImage, setHasImage] = useState(false)
  const [filterId, setFilterId] = useState(FILTERS[0].id)
  const [strength, setStrength] = useState(FILTERS[0].defaultStrength)
  const [comparing, setComparing] = useState(false)
  const [faces, setFaces] = useState<Face[]>([])
  const [detection, setDetection] = useState<Detection>('idle')
  const [editing, setEditing] = useState(false)
  const [aspect, setAspect] = useState(1)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const filter = FILTERS.find((f) => f.id === filterId) ?? FILTERS[0]

  // Created on first use so a missing WebGL shows an error instead of a blank page.
  const getRenderer = useCallback((): FlashRenderer | null => {
    if (!rendererRef.current && canvasRef.current) {
      try {
        rendererRef.current = new FlashRenderer(canvasRef.current)
      } catch (e) {
        setError((e as Error).message)
      }
    }
    return rendererRef.current
  }, [])

  useEffect(() => {
    if (!hasImage || !rendererRef.current) return
    rendererRef.current.setFaces(faces)
    rendererRef.current.render(resolveParams(filter), comparing ? 0 : strength / 100)
  }, [hasImage, filter, strength, comparing, faces])

  const openFile = useCallback(async (file: File) => {
    setError('')
    const renderer = getRenderer()
    if (!renderer) return
    try {
      let bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
      const limit = Math.min(MAX_EDGE, renderer.maxSize)
      const scale = Math.min(1, limit / Math.max(bitmap.width, bitmap.height))
      if (scale < 1) {
        const resized = await createImageBitmap(bitmap, {
          resizeWidth: Math.round(bitmap.width * scale),
          resizeHeight: Math.round(bitmap.height * scale),
          resizeQuality: 'high',
        })
        bitmap.close()
        bitmap = resized
      }
      fileNameRef.current = file.name.replace(/\.[^.]+$/, '') || 'photo'
      renderer.setImage(bitmap, bitmap.width, bitmap.height)
      setAspect(bitmap.width / bitmap.height)
      setFaces([])
      setEditing(false)
      setHasImage(true)
      setDetection('detecting')

      const found = await detectFaces(bitmap, bitmap.width, bitmap.height)
      bitmap.close()
      if (found === null) {
        setDetection('off')
      } else {
        setFaces(found.map((f) => ({ ...f, id: newFaceId(), source: 'auto' })))
        setDetection('done')
      }
    } catch (e) {
      console.error(e)
      setError('這個檔案打不開，請換一張 JPG 或 PNG 照片試試')
    }
  }, [getRenderer])

  const pickFilter = (id: string) => {
    const next = FILTERS.find((f) => f.id === id)!
    setFilterId(id)
    setStrength(next.defaultStrength)
  }

  const save = async () => {
    const renderer = rendererRef.current
    if (!renderer) return
    setSaving(true)
    try {
      renderer.render(resolveParams(filter), strength / 100)
      const blob = await renderer.toBlob()
      const name = `${fileNameRef.current}_${filter.id}.jpg`
      const file = new File([blob], name, { type: 'image/jpeg' })
      // On phones the share sheet is the way to "Save Image" to Photos.
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file] }).catch(() => {})
      } else {
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = name
        a.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <main className="app">
      <header className="top">
        <h1>閃光濾鏡</h1>
        {hasImage && (
          <label className="link">
            換一張
            <input type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && openFile(e.target.files[0])} />
          </label>
        )}
      </header>

      <section className="stage">
        <div className={hasImage ? 'canvas-wrap' : 'canvas-wrap hidden'}>
          <canvas
            ref={canvasRef}
            className="photo"
            onPointerDown={() => !editing && setComparing(true)}
            onPointerUp={() => setComparing(false)}
            onPointerLeave={() => setComparing(false)}
            onPointerCancel={() => setComparing(false)}
            onContextMenu={(e) => e.preventDefault()}
          />
          {editing && <FaceEditor faces={faces} aspect={aspect} onChange={setFaces} />}
        </div>
        {!hasImage && (
          <label
            className="drop"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault()
              const f = e.dataTransfer.files[0]
              if (f) openFile(f)
            }}
          >
            <span className="big">選一張照片</span>
            <span className="muted">暗的、逆光的照片效果最明顯</span>
            <input type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && openFile(e.target.files[0])} />
          </label>
        )}
        {comparing && <span className="badge">原圖</span>}
      </section>

      {error && <p className="error">{error}</p>}

      {hasImage && (
        <>
          <div className="status-row">
            <p className="status">
              {editing ? (
                <span>點照片加臉 · 拖曳移動 · 拉右下角圓點調大小</span>
              ) : (
                <>
                  {detection === 'detecting' && '正在找臉…'}
                  {detection === 'off' && faces.length === 0 && '人臉偵測無法使用，改成整張照片補光'}
                  {detection !== 'detecting' && detection !== 'off' && faces.length === 0 && '沒找到臉，改成整張照片補光'}
                  {detection !== 'detecting' && faces.length > 0 && `${faces.length} 張臉`}
                  <span className="muted"> · 按住照片看原圖</span>
                </>
              )}
            </p>
            <button
              className={editing ? 'mark on' : 'mark'}
              disabled={detection === 'detecting'}
              onClick={() => setEditing(!editing)}
            >
              {editing ? '完成' : '標記臉部'}
            </button>
          </div>
          {!editing && detection === 'done' && faces.length === 0 && (
            <p className="hint small">戴帽子、臉被擋住或離太遠時常常找不到，可以按「標記臉部」自己點。</p>
          )}

          <div className="filters" role="radiogroup" aria-label="濾鏡">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                role="radio"
                aria-checked={f.id === filter.id}
                className={f.id === filter.id ? 'chip on' : 'chip'}
                onClick={() => pickFilter(f.id)}
              >
                {f.name}
              </button>
            ))}
          </div>
          <p className="muted small">{filter.description}</p>

          <label className="slider">
            <span>強度</span>
            <input type="range" min={0} max={100} value={strength} onChange={(e) => setStrength(+e.target.value)} />
            <span className="num">{strength}%</span>
          </label>

          <button className="save" onClick={save} disabled={saving}>
            {saving ? '處理中…' : '儲存照片'}
          </button>
        </>
      )}

      <footer className="muted small">照片只在你的裝置上處理，不會上傳到任何地方。</footer>
    </main>
  )
}
