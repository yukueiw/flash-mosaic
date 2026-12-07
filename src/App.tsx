import { useCallback, useEffect, useRef, useState } from 'react'
import { FlashRenderer } from './engine/renderer'
import { detectFaces } from './face/detector'
import { FaceEditor } from './face/FaceEditor'
import { newFaceId, type Face } from './face/faces'
import { FILTERS, resolveParams } from './filters'
import { BATCH_LIMIT, runBatch, type BatchResult } from './lib/batch'
import { readCaptureDate, withCaptureDate, type CaptureDate } from './lib/exif'
import { baseName, deliverFiles, loadBitmap, MAX_EDGE } from './lib/image'
import './App.css'

type Detection = 'idle' | 'detecting' | 'done' | 'off'

interface Batch {
  total: number
  done: number
  skipped: number
  look: string
  result?: BatchResult
}

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const rendererRef = useRef<FlashRenderer | null>(null)
  const fileNameRef = useRef('photo')
  const captureRef = useRef<CaptureDate | null>(null)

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
  const [batch, setBatch] = useState<Batch | null>(null)
  const [toast, setToast] = useState(false)
  const toastTimer = useRef(0)

  const showDone = (ok: boolean) => {
    if (!ok) return
    clearTimeout(toastTimer.current)
    setToast(true)
    toastTimer.current = window.setTimeout(() => setToast(false), 2000)
  }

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
      const bitmap = await loadBitmap(file, Math.min(MAX_EDGE, renderer.maxSize))
      fileNameRef.current = baseName(file)
      captureRef.current = await readCaptureDate(file)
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
      const blob = await withCaptureDate(await renderer.toBlob(), captureRef.current)
      const name = `${fileNameRef.current}_${filter.id}.jpg`
      showDone(await deliverFiles([new File([blob], name, { type: 'image/jpeg' })]))
    } finally {
      setSaving(false)
    }
  }

  const startBatch = async (list: FileList) => {
    const picked = Array.from(list)
    const inputs = picked.slice(0, BATCH_LIMIT)
    const params = resolveParams(filter)
    setBatch({ total: inputs.length, done: 0, skipped: picked.length - inputs.length, look: `${filter.name} ${strength}%` })
    try {
      const result = await runBatch(inputs, params, strength / 100, filter.id, (done) =>
        setBatch((b) => b && { ...b, done }),
      )
      setBatch((b) => b && { ...b, result })
    } catch (e) {
      console.error(e)
      setBatch(null)
      setError('批次處理失敗，請少選幾張再試一次')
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

          <button className="save" onClick={save} disabled={saving || !!batch}>
            {saving ? '處理中…' : '儲存照片'}
          </button>

          {!batch && (
            <label className="batch-pick">
              用同樣效果處理多張照片（最多 {BATCH_LIMIT} 張）
              <input
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  if (e.target.files?.length) startBatch(e.target.files)
                  e.target.value = ''
                }}
              />
            </label>
          )}

          {batch && (
            <div className="batch">
              {!batch.result ? (
                <>
                  <p>
                    處理中 {batch.done} / {batch.total}
                  </p>
                  <progress max={batch.total} value={batch.done} />
                </>
              ) : (
                <>
                  <p>
                    完成 {batch.result.files.length} 張，效果：{batch.look}
                  </p>
                  {batch.skipped > 0 && <p className="muted small">一次最多 {BATCH_LIMIT} 張，另外 {batch.skipped} 張沒有處理</p>}
                  {batch.result.failed.length > 0 && (
                    <p className="error small">打不開：{batch.result.failed.join('、')}</p>
                  )}
                  <p className="muted small">批次處理只用自動找到的臉，手動標記只套用在上面這張</p>
                  <div className="batch-actions">
                    <button className="save" disabled={!batch.result.files.length} onClick={async () => showDone(await deliverFiles(batch.result!.files))}>
                      儲存 {batch.result.files.length} 張照片
                    </button>
                    <button className="mark" onClick={() => setBatch(null)}>
                      關閉
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </>
      )}

      {toast && (
        <div className="toast" role="status">
          完成 ✓
        </div>
      )}

      <footer className="muted small">照片只在你的裝置上處理，不會上傳到任何地方。</footer>
    </main>
  )
}
