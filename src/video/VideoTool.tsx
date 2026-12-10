import { useEffect, useRef, useState } from 'react'
import { baseName, deliverFiles } from '../lib/image'
import { useDoneToast } from '../lib/useDoneToast'
import { SILHOUETTE_MAX_SECONDS, type VideoStyle } from './mosaic'
import { ensureModels, MODEL_SETS, progressText, type Progress } from '../lib/models'
import { canWriteToDisk } from './diskOutput'
import { analyze, exportVideo, readInfo, VideoError, type VideoInfo } from './pipeline'
import { estimateMB, maxSecondsAny, maxSecondsFor, outputBitrate, outputSize, QUALITY, type OutputQuality } from './quality'
import { formatTime } from '../lib/time'
import { ReviewPanel } from './ReviewPanel'
import type { Track } from './tracker'

type Stage =
  | { name: 'idle' }
  | { name: 'analyzing'; progress: number }
  | { name: 'review' }
  | { name: 'exporting'; progress: number }
  | { name: 'done'; file: File }

const COVERAGE_LABEL: Record<VideoStyle, string> = { eyes: '只遮眼睛', face: '整張臉', silhouette: '彩色剪影' }

export function VideoTool() {
  const [stage, setStage] = useState<Stage>({ name: 'idle' })
  const [error, setError] = useState('')
  const [url, setUrl] = useState('')
  const [coverage, setCoverage] = useState<VideoStyle>('eyes')
  const [quality, setQuality] = useState<OutputQuality>('standard')
  const [source, setSource] = useState<{ file: File; info: VideoInfo } | null>(null)
  const [tracks, setTracks] = useState<Track[]>([])
  const [kept, setKept] = useState<Set<number>>(new Set())
  const abortRef = useRef<AbortController | null>(null)
  const [showDone, toast] = useDoneToast()
  // Exporting is not saving: people took the finished export for a download.
  // Point them at the save button, and say once it has been saved.
  const [saved, setSaved] = useState(false)
  // Silhouette models (~25 MB the first time), fetched with progress when chosen.
  const [silProgress, setSilProgress] = useState<Progress | null>(null)
  const [silReady, setSilReady] = useState(false)
  const [silError, setSilError] = useState(false)
  useEffect(() => {
    if (coverage !== 'silhouette' || silReady) return
    let live = true
    ensureModels(MODEL_SETS.videoSilhouette, (p) => {
      if (!live) return
      setSilProgress(p)
      setSilError(false)
    })
      .then(() => live && setSilReady(true))
      .catch(() => live && setSilError(true))
    return () => {
      live = false
    }
  }, [coverage, silReady])
  const silWaiting = coverage === 'silhouette' && !silReady
  const saveRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (stage.name !== 'done') return
    saveRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [stage.name])

  // Long videos need the export to stream to private storage; check once.
  const [disk, setDisk] = useState(false)
  useEffect(() => {
    void canWriteToDisk().then(setDisk)
  }, [])
  const maxSeconds = maxSecondsAny(disk)

  useEffect(() => () => abortRef.current?.abort(), [])
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url])

  const fail = (e: unknown, aborted: boolean, back: Stage) => {
    setStage(back)
    if (aborted) return
    console.error(e)
    setError(e instanceof VideoError ? e.message : '影片處理失敗，請換一支影片或改用電腦試試')
  }

  const start = async (file: File) => {
    setError('')
    setUrl('')
    setSource(null)
    const abort = new AbortController()
    abortRef.current = abort
    try {
      const info = await readInfo(file)
      // Silhouettes are for short clips only; fall back for longer ones.
      if (info.duration > SILHOUETTE_MAX_SECONDS + 0.5) setCoverage((c) => (c === 'silhouette' ? 'eyes' : c))
      if (info.duration > maxSeconds) {
        throw new VideoError(`影片長度 ${formatTime(info.duration)}，目前最長只能處理 ${formatTime(maxSeconds)}`)
      }
      setStage({ name: 'analyzing', progress: 0 })
      const found = await analyze(file, (p) => setStage({ name: 'analyzing', progress: p }), abort.signal)
      setTracks(found)
      setKept(new Set())
      setSource({ file, info })
      setQuality('standard')
      setStage({ name: 'review' })
    } catch (e) {
      fail(e, abort.signal.aborted, { name: 'idle' })
    }
  }

  const render = async () => {
    if (!source) return
    setError('')
    const abort = new AbortController()
    abortRef.current = abort
    try {
      setStage({ name: 'exporting', progress: 0 })
      const blob = await exportVideo(
        source.file,
        source.info,
        tracks.filter((t) => !kept.has(t.id)),
        coverage,
        // The high preset has a shorter limit; longer videos use standard.
        source.info.duration > maxSecondsFor(quality, disk) ? 'standard' : quality,
        (p) => setStage({ name: 'exporting', progress: p }),
        abort.signal,
        tracks.filter((t) => kept.has(t.id)),
      )
      const out = new File([blob], `${baseName(source.file)}_mosaic.mp4`, { type: 'video/mp4' })
      setUrl(URL.createObjectURL(out))
      setSaved(false)
      setStage({ name: 'done', file: out })
    } catch (e) {
      fail(e, abort.signal.aborted, { name: 'review' })
    }
  }

  const cancel = () => {
    abortRef.current?.abort()
    setStage(stage.name === 'exporting' ? { name: 'review' } : { name: 'idle' })
  }

  const blurred = tracks.filter((t) => !kept.has(t.id)).length

  const newVideoLink = (
    <label className="batch-pick">
      換一支影片
      <input
        type="file"
        accept="video/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) start(f)
          e.target.value = ''
        }}
      />
    </label>
  )

  const coveragePicker = (
    <div className="coverage" role="radiogroup" aria-label="遮住範圍">
      <span>遮住範圍</span>
      {(['eyes', 'face', 'silhouette'] as const).map((c) => {
        // Silhouettes segment every frame; a test for short clips only.
        const tooLong = c === 'silhouette' && !!source && source.info.duration > SILHOUETTE_MAX_SECONDS + 0.5
        return (
          <button
            key={c}
            role="radio"
            aria-checked={coverage === c}
            disabled={tooLong}
            className={coverage === c ? 'chip on' : 'chip'}
            onClick={() => setCoverage(c)}
          >
            {COVERAGE_LABEL[c]}
            {c === 'silhouette' && '（測試）'}
          </button>
        )
      })}
    </div>
  )

  const tooLongFor = (q: OutputQuality) => !!source && source.info.duration > maxSecondsFor(q, disk)

  const sizeFor = (q: OutputQuality) => {
    if (!source) return ''
    const { width, height, fps, bitrate, duration } = source.info
    const size = outputSize(width, height, QUALITY[q])
    const mb = estimateMB(outputBitrate(size.width, size.height, fps, bitrate, QUALITY[q]), duration)
    return `${Math.max(size.width, size.height) >= 3800 ? '4K' : `${Math.min(size.width, size.height)}p`}・約 ${mb} MB`
  }

  const qualityPicker = (
    <div className="quality">
      <div className="coverage" role="radiogroup" aria-label="畫質">
        <span>畫質　</span>
        {(['standard', 'high'] as const).map((q) => (
          <button
            key={q}
            role="radio"
            aria-checked={quality === q}
            className={quality === q ? 'chip on' : 'chip'}
            disabled={tooLongFor(q)}
            onClick={() => setQuality(q)}
          >
            {QUALITY[q].label}
          </button>
        ))}
      </div>
      <p className="muted small">
        {QUALITY[quality].detail}・{sizeFor(quality)}
        {tooLongFor('high') && `。高畫質目前最長 ${formatTime(maxSecondsFor('high', disk))}`}
      </p>
      {source?.info.hdr && (
        <p className="muted small">這支影片是 HDR。輸出會轉成一般色彩（SDR），亮部和顏色可能看起來比原片平一點。</p>
      )}
    </div>
  )

  if (stage.name === 'review' && source) {
    return (
      <>
        <ReviewPanel
          file={source.file}
          width={source.info.width}
          height={source.info.height}
          tracks={tracks}
          onTracksChange={setTracks}
          kept={kept}
          onKeptChange={setKept}
          coverage={coverage}
        />
        {coveragePicker}
        {coverage === 'eyes' && <p className="muted small">只遮眼睛比較自然，但認識的人仍可能認出來。</p>}
        {coverage === 'silhouette' && (
          <p className="muted small">測試版：每一格都要描輪廓，只開放 {SILHOUETTE_MAX_SECONDS} 秒以內的影片，輸出會比較久。暫停影片可以預覽效果。</p>
        )}
        {coverage !== 'silhouette' && source && source.info.duration > SILHOUETTE_MAX_SECONDS + 0.5 && (
          <p className="muted small">彩色剪影目前是測試版，只開放 {SILHOUETTE_MAX_SECONDS} 秒以內的影片。</p>
        )}
        {qualityPicker}
        {error && <p className="error">{error}</p>}
        {silWaiting && (
          <p className="muted small">
            {silError ? '剪影模型下載失敗，請確認網路後重新選一次「彩色剪影」' : `下載剪影模型 ${silProgress ? progressText(silProgress) : '準備中'} · 只有第一次需要`}
          </p>
        )}
        <button className="save" onClick={render} disabled={blurred === 0 || silWaiting}>
          {blurred === 0 ? '沒有要打碼的臉' : silWaiting ? '等模型下載完成…' : coverage === 'silhouette' ? `輸出影片（${blurred} 個人換成剪影）` : `輸出影片（${blurred} 張臉打碼）`}
        </button>
        {newVideoLink}
      </>
    )
  }

  const busy = stage.name === 'analyzing' || stage.name === 'exporting'

  return (
    <>
      <section className="stage video-stage">
        {stage.name === 'done' && url ? (
          <video className="result-video" src={url} controls playsInline />
        ) : busy ? (
          <div className="progress-box">
            <p className="big-text">
              {stage.name === 'analyzing' ? '找臉中' : '輸出影片中'} {Math.round(stage.progress * 100)}%
            </p>
            <progress max={1} value={stage.progress} />
            <p className="muted small">
              {stage.name === 'analyzing'
                ? '逐格找出影片裡的臉和人（側臉、背影、遠處的人也會找），找完可以選擇要打碼誰'
                : coverage === 'silhouette'
                  ? `把 ${blurred} 個人換成彩色剪影（${QUALITY[quality].label}）· 每一格都要描輪廓，會比較久`
                  : `替 ${blurred} 張臉打上馬賽克（${COVERAGE_LABEL[coverage]}・${QUALITY[quality].label}）`}
            </p>
            <p className="muted small">處理期間請不要切換 App 或鎖定螢幕</p>
            <button className="mark" onClick={cancel}>
              取消
            </button>
          </div>
        ) : (
          <label className="drop">
            <span className="big">選一支影片</span>
            <span className="muted">找出影片裡的臉，選好要打碼誰，再輸出</span>
            <span className="muted small">
              標準畫質最長 {formatTime(maxSecondsFor('standard', disk))}，高畫質（4K）最長 {formatTime(maxSecondsFor('high', disk))}
            </span>
            <input
              type="file"
              accept="video/*"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) start(f)
                e.target.value = ''
              }}
            />
          </label>
        )}
      </section>

      {error && <p className="error">{error}</p>}

      {stage.name === 'done' && (
        <>
          <p className="status">
            {coverage === 'silhouette' ? `${blurred} 個人已換成彩色剪影` : `${blurred} 張臉已打上馬賽克（${COVERAGE_LABEL[coverage]}）`}
          </p>
          {!saved && <p className="hint small">輸出好了，但還沒存進手機：請按下面的「儲存影片」。</p>}
          <p className="muted small">自動偵測可能有漏網之魚，儲存前請把影片看過一遍。</p>
          <button
            ref={saveRef}
            className="save"
            onClick={async () => {
              const ok = await deliverFiles([stage.file])
              if (ok) setSaved(true)
              showDone(ok)
            }}
          >
            {saved ? '再存一次' : '儲存影片'}
          </button>
          <button className="save secondary" onClick={() => setStage({ name: 'review' })}>
            回去調整
          </button>
          {newVideoLink}
        </>
      )}

      {toast}
    </>
  )
}
