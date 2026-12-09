import { useCallback, useEffect, useRef, useState } from 'react'
import type { FaceBox } from '../engine/renderer'
import { FaceEditor } from '../face/FaceEditor'
import type { Face } from '../face/faces'
import { formatPrecise, formatTime } from '../lib/time'
import { eyeBand, pixelate, type VideoStyle } from './mosaic'
import { paintSilhouettes, peopleAt, silhouettesReady } from './silhouette'
import { findFaceNear } from './snap'
import { fullSpan, newTrackId, regionAt, setKeyframe, trackSpan, type Region, type Track } from './tracker'

interface Props {
  file: File
  width: number
  height: number
  tracks: Track[]
  onTracksChange: (tracks: Track[]) => void
  /** Ids of tracks left uncovered. */
  kept: Set<number>
  onKeptChange: (kept: Set<number>) => void
  coverage: VideoStyle
}

const PREVIEW_EDGE = 960

function regionFromFace(face: FaceBox, width: number, height: number): Region {
  return { face, eyes: eyeBand(face, width, height) }
}

/** The keyframe nearest to `time`, used to show a manual box outside its span. */
function nearestRegion(track: Track, time: number): Region {
  return track.points.reduce((a, b) => (Math.abs(b.time - time) < Math.abs(a.time - time) ? b : a)).region
}

export function ReviewPanel({ file, width, height, tracks, onTracksChange, kept, onKeptChange, coverage }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  // Bumped on every redraw, so a slow silhouette paint never lands on a newer frame.
  const paintToken = useRef(0)
  const [src] = useState(() => URL.createObjectURL(file))
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [editingId, setEditingId] = useState<number | null>(null)
  // An automatically found person picked in the list, to trim or switch.
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [trimMsg, setTrimMsg] = useState('')
  const [snap, setSnap] = useState<'idle' | 'searching' | 'found' | 'head' | 'none'>('idle')
  // Latest tracks for async work that finishes after a re-render.
  const tracksRef = useRef(tracks)
  useEffect(() => {
    tracksRef.current = tracks
  }, [tracks])

  const scale = Math.min(1, PREVIEW_EDGE / Math.max(width, height))
  const cw = Math.round(width * scale)
  const ch = Math.round(height * scale)
  const editing = tracks.find((t) => t.id === editingId) ?? null
  const selected = tracks.find((t) => t.id === selectedId) ?? null

  useEffect(() => () => URL.revokeObjectURL(src), [src])

  // Draw the current frame with the mosaic as it will be exported.
  const draw = useCallback(() => {
    const video = videoRef.current
    const canvas = canvasRef.current
    if (!video || !canvas || video.readyState < 2) return
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
    const t = video.currentTime
    const covered: FaceBox[] = []
    const outlined: FaceBox[] = []
    let highlight: FaceBox | null = null
    for (const track of tracks) {
      if (track.id === editingId) continue
      const r = regionAt(track, t)
      if (!r) continue
      if (track.id === selectedId) highlight = r.face
      if (kept.has(track.id)) outlined.push(r.face)
      else covered.push(coverage === 'eyes' ? r.eyes : r.face)
    }
    if (coverage === 'silhouette') {
      // Segmenting is too slow for playback; paint the paused frame only,
      // and only if no newer frame has been drawn by the time the model is ready.
      const token = ++paintToken.current
      if (video.paused) {
        const hidden = tracks.filter((tr) => !kept.has(tr.id) && tr.id !== editingId)
        const keptTracks = tracks.filter((tr) => kept.has(tr.id))
        void silhouettesReady().then(() => {
          if (token !== paintToken.current) return
          void paintSilhouettes(ctx, peopleAt(hidden, keptTracks, t))
        })
      }
    } else pixelate(ctx, covered, coverage)
    // White over a dark edge, so the boxes show on light and dark footage alike.
    const box = (b: FaceBox, pad: number, width: number, dash: number[]) => {
      const r = [b.x * canvas.width - pad, b.y * canvas.height - pad, b.width * canvas.width + pad * 2, b.height * canvas.height + pad * 2] as const
      ctx.setLineDash(dash)
      ctx.lineWidth = width + 2
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)'
      ctx.strokeRect(...r)
      ctx.lineWidth = width
      ctx.strokeStyle = '#FFFFFF'
      ctx.strokeRect(...r)
    }
    for (const b of outlined) box(b, 0, 1.5, [6, 4])
    if (highlight) box(highlight, 4, 2.5, [])
    ctx.setLineDash([])
  }, [tracks, kept, coverage, editingId, selectedId])

  // Redraw on every decoded frame while playing, and after seeks.
  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    let handle = 0
    let stopped = false
    let first = true
    const tick = () => {
      if (stopped) return
      // While paused nothing new is decoded; redrawing anyway (the timer
      // fallback) would wipe a silhouette preview before it lands.
      if (first || !video.paused) draw()
      first = false
      setTime(video.currentTime)
      if (video.requestVideoFrameCallback) handle = video.requestVideoFrameCallback(tick)
      else handle = requestAnimationFrame(tick)
    }
    tick()
    const onSeeked = () => {
      draw()
      setTime(video.currentTime)
    }
    video.addEventListener('seeked', onSeeked)
    video.addEventListener('loadeddata', onSeeked)
    // Pausing shows the silhouette preview of the frame stopped on.
    video.addEventListener('pause', onSeeked)
    return () => {
      stopped = true
      if (video.cancelVideoFrameCallback) video.cancelVideoFrameCallback(handle)
      else cancelAnimationFrame(handle)
      video.removeEventListener('seeked', onSeeked)
      video.removeEventListener('loadeddata', onSeeked)
      video.removeEventListener('pause', onSeeked)
    }
  }, [draw])

  const seek = (t: number) => {
    const video = videoRef.current
    if (!video) return
    video.currentTime = Math.max(0, Math.min(t, duration || t))
  }

  const togglePlay = () => {
    const video = videoRef.current
    if (!video) return
    if (video.paused) void video.play()
    else video.pause()
  }

  const toggleKept = (id: number) => {
    const next = new Set(kept)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    onKeptChange(next)
  }

  // Tap a face in the preview to switch it between covered and kept.
  const tapPreview = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = (e.clientX - rect.left) / rect.width
    const y = (e.clientY - rect.top) / rect.height
    const t = videoRef.current?.currentTime ?? 0
    const hit = tracks.find((track) => {
      const r = regionAt(track, t)
      if (!r) return false
      const f = r.face
      return x >= f.x && x <= f.x + f.width && y >= f.y && y <= f.y + f.height
    })
    if (hit) toggleKept(hit.id)
  }

  const addManual = () => {
    videoRef.current?.pause()
    // About a fifth of the shorter side: easy to grab, then resize to fit.
    const w = 0.2 * Math.min(1, height / width)
    const h = w * (width / height) * 1.25
    const face = { x: 0.5 - w / 2, y: 0.4 - h / 2, width: w, height: h }
    const track: Track = {
      id: newTrackId(),
      source: 'manual',
      points: [{ time: videoRef.current?.currentTime ?? 0, region: regionFromFace(face, width, height) }],
    }
    onTracksChange([...tracks, track])
    setEditingId(track.id)
    setSnap('idle')
  }

  // After the user places a box, zoom into that spot and look for the face
  // again; if found, line the box up with it and use the real eye positions.
  const snapToFace = async (drawn: Face) => {
    const video = videoRef.current
    const id = editingId
    if (!video || id === null) return
    const t = video.currentTime
    setSnap('searching')
    const found = await findFaceNear(video, drawn)
    if (!found) return setSnap('none')
    const f = found.face
    const face = { x: f.x, y: f.y, width: f.width, height: f.height }
    const eyes = eyeBand(f, width, height, found.kind)
    onTracksChange(tracksRef.current.map((tr) => (tr.id === id ? setKeyframe(tr, t, { face, eyes }) : tr)))
    setSnap(found.kind === 'face' ? 'found' : 'head')
  }

  // Cut a person's covered time at the current moment.
  const trimHere = (track: Track, side: 'start' | 'end') => {
    const t = videoRef.current?.currentTime ?? time
    const [start, end] = trackSpan(track)
    if (side === 'end' && t <= start) return setTrimMsg('結束時間要在開始時間之後，請先把影片往後拖')
    if (side === 'start' && t >= end) return setTrimMsg('開始時間要在結束時間之前，請先把影片往前拖')
    setTrimMsg('')
    onTracksChange(tracks.map((tr) => (tr.id !== track.id ? tr : side === 'end' ? { ...tr, trimEnd: t } : { ...tr, trimStart: t })))
  }

  const resetTrim = (track: Track) => {
    setTrimMsg('')
    onTracksChange(tracks.map((tr) => (tr.id === track.id ? { ...tr, trimStart: undefined, trimEnd: undefined } : tr)))
  }

  const select = (id: number | null) => {
    setSelectedId(id)
    setTrimMsg('')
  }

  const removeTrack = (id: number) => {
    onTracksChange(tracks.filter((t) => t.id !== id))
    if (editingId === id) setEditingId(null)
  }

  // The manual box being edited, shown through the shared face editor.
  const editorFaces: Face[] = editing
    ? [{ id: editing.id, source: 'manual', ...(regionAt(editing, time) ?? nearestRegion(editing, time)).face }]
    : []

  const onEditorChange = (faces: Face[]) => {
    if (!editing) return
    if (faces.length === 0) return removeTrack(editing.id)
    // The editor adds a new face on a tap in empty space; treat that as "move here".
    const moved = faces.find((f) => f.id === editing.id) ?? faces[faces.length - 1]
    const face = { x: moved.x, y: moved.y, width: moved.width, height: moved.height }
    const t = videoRef.current?.currentTime ?? time
    onTracksChange(tracks.map((tr) => (tr.id === editing.id ? setKeyframe(tr, t, regionFromFace(face, width, height)) : tr)))
  }

  const blurred = tracks.filter((t) => !kept.has(t.id)).length

  return (
    <div className="review">
      <div className="preview-wrap">
        <video
          ref={videoRef}
          src={src}
          playsInline
          preload="auto"
          className="preview-source"
          onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
        />
        <div className="canvas-wrap">
          <canvas ref={canvasRef} width={cw} height={ch} className="photo preview-canvas" onPointerUp={editing ? undefined : tapPreview} />
          {editing && (
            <FaceEditor faces={editorFaces} aspect={width / height} onChange={onEditorChange} onCommit={snapToFace} />
          )}
        </div>
      </div>

      <div className="player">
        <button className="mark" onClick={togglePlay} aria-label={playing ? '暫停' : '播放'}>
          {playing ? '❚❚' : '▶'}
        </button>
        <input type="range" min={0} max={duration || 0} step={1 / 30} value={time} onChange={(e) => seek(+e.target.value)} />
        <span className="num small">
          {formatTime(time)} / {formatTime(duration)}
        </span>
      </div>

      {editing ? (
        <div className="edit-help">
          <p className="small">
            拖曳方框蓋住漏掉的臉。讓影片走到別的時間點再移動方框，馬賽克會在兩個位置之間跟著移動。
          </p>
          {snap !== 'idle' && (
            <p className={snap === 'found' || snap === 'head' ? 'small ok' : 'muted small'}>
              {snap === 'searching' && '正在方框附近找臉…'}
              {snap === 'found' && '找到臉了，方框已對準，眼睛位置也會跟著對準'}
              {snap === 'head' && '找到人了，方框已對準頭部（側臉或太遠，眼睛位置用估計的）'}
              {snap === 'none' && '附近沒找到臉，會照你畫的範圍遮（眼睛位置用估計的）'}
            </p>
          )}
          <p className="muted small">
            已設定 {editing.points.length} 個位置，從 {formatTime(trackSpan(editing)[0])} 到 {formatTime(trackSpan(editing)[1])}
          </p>
          <div className="batch-actions">
            <button className="save" onClick={() => (setEditingId(null), setSnap('idle'))}>
              完成
            </button>
            <button className="mark" onClick={() => removeTrack(editing.id)}>
              刪除
            </button>
          </div>
        </div>
      ) : (
        <>
          <p className="status">
            {tracks.length} 張臉：{blurred} 個打碼、{tracks.length - blurred} 個保留
          </p>
          <p className="muted small">點預覽畫面上的臉切換打碼／保留（虛線框 = 保留）。點下面的縮圖可以調整這個人的時間。</p>

          <div className="people">
            {tracks.map((t) => {
              const [start, end] = trackSpan(t)
              const isKept = kept.has(t.id)
              return (
                <div key={t.id} className={`person${isKept ? ' kept' : ''}${t.id === selectedId ? ' selected' : ''}`}>
                  <button
                    className="person-thumb"
                    onClick={() => (t.source === 'manual' ? setEditingId(t.id) : select(t.id === selectedId ? null : t.id))}
                  >
                    {t.thumb ? <img src={t.thumb} alt="" /> : <span className="manual-label">{t.source === 'manual' ? '手動' : '臉'}</span>}
                    <span className="person-state">{t.source === 'manual' ? '編輯' : isKept ? '保留' : '打碼'}</span>
                  </button>
                  <button className="person-time" onClick={() => seek(start)}>
                    {formatTime(start)}–{formatTime(end)}
                  </button>
                </div>
              )
            })}
          </div>

          {selected && selected.source === 'auto' && (
            <div className="edit-help">
              <p className="small">
                這個人：{formatPrecise(trackSpan(selected)[0])} – {formatPrecise(trackSpan(selected)[1])}
                {(selected.trimStart !== undefined || selected.trimEnd !== undefined) && (
                  <span className="muted">
                    （原本 {formatPrecise(fullSpan(selected)[0])} – {formatPrecise(fullSpan(selected)[1])}）
                  </span>
                )}
              </p>
              <div className="batch-actions">
                <button className="mark" onClick={() => seek(trackSpan(selected)[0])}>
                  跳到開頭
                </button>
                <button className="mark" onClick={() => seek(trackSpan(selected)[1] - 0.05)}>
                  跳到結尾
                </button>
              </div>
              <p className="muted small">馬賽克太早出現或太晚消失？把影片停在正確的那一刻，再按：</p>
              <div className="batch-actions">
                <button className="save secondary" onClick={() => trimHere(selected, 'start')}>
                  從這裡開始
                </button>
                <button className="save secondary" onClick={() => trimHere(selected, 'end')}>
                  到這裡結束
                </button>
              </div>
              {trimMsg && <p className="error small">{trimMsg}</p>}
              <div className="batch-actions">
                <button className="save" onClick={() => toggleKept(selected.id)}>
                  {kept.has(selected.id) ? '改成打碼' : '改成保留'}
                </button>
                {(selected.trimStart !== undefined || selected.trimEnd !== undefined) && (
                  <button className="mark" onClick={() => resetTrim(selected)}>
                    還原時間
                  </button>
                )}
                <button className="mark" onClick={() => select(null)}>
                  關閉
                </button>
              </div>
            </div>
          )}

          <button className="save secondary" onClick={addManual}>
            ＋ 補一個漏掉的臉
          </button>
        </>
      )}
    </div>
  )
}
