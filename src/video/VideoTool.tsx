import { useEffect, useRef, useState } from 'react'
import { baseName, deliverFiles } from '../lib/image'
import { useDoneToast } from '../lib/useDoneToast'
import type { Coverage } from './mosaic'
import { analyze, exportVideo, MAX_SECONDS, readInfo, VideoError } from './pipeline'
import type { Track } from './tracker'

type Stage =
  | { name: 'idle' }
  | { name: 'analyzing'; progress: number }
  | { name: 'exporting'; progress: number; faces: number }
  | { name: 'done'; faces: number; file: File | null; coverage: Coverage }

const COVERAGE_LABEL: Record<Coverage, string> = { eyes: '只遮眼睛', face: '整張臉' }

const formatTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`

export function VideoTool() {
  const [stage, setStage] = useState<Stage>({ name: 'idle' })
  const [error, setError] = useState('')
  const [url, setUrl] = useState('')
  const abortRef = useRef<AbortController | null>(null)
  const [coverage, setCoverage] = useState<Coverage>('eyes')
  // Kept after analysis so switching coverage only redoes the export step.
  const [source, setSource] = useState<{ file: File; tracks: Track[] } | null>(null)
  const [showDone, toast] = useDoneToast()

  useEffect(() => () => abortRef.current?.abort(), [])
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url])

  const run = async (work: (abort: AbortController) => Promise<void>) => {
    setError('')
    setUrl('')
    const abort = new AbortController()
    abortRef.current = abort
    try {
      await work(abort)
    } catch (e) {
      setStage({ name: 'idle' })
      if (abort.signal.aborted) return
      console.error(e)
      setError(e instanceof VideoError ? e.message : '影片處理失敗，請換一支影片或改用電腦試試')
    }
  }

  const render = async (file: File, tracks: Track[], cover: Coverage, abort: AbortController) => {
    setStage({ name: 'exporting', progress: 0, faces: tracks.length })
    const blob = await exportVideo(
      file,
      tracks,
      cover,
      (p) => setStage({ name: 'exporting', progress: p, faces: tracks.length }),
      abort.signal,
    )
    const out = new File([blob], `${baseName(file)}_mosaic.mp4`, { type: 'video/mp4' })
    setUrl(URL.createObjectURL(out))
    setStage({ name: 'done', faces: tracks.length, file: out, coverage: cover })
  }

  const start = (file: File) =>
    run(async (abort) => {
      setSource(null)
      const info = await readInfo(file)
      if (info.duration > MAX_SECONDS) {
        throw new VideoError(`影片長度 ${formatTime(info.duration)}，目前最長只能處理 ${formatTime(MAX_SECONDS)}`)
      }

      setStage({ name: 'analyzing', progress: 0 })
      const tracks = await analyze(file, (p) => setStage({ name: 'analyzing', progress: p }), abort.signal)
      if (tracks.length === 0) {
        setStage({ name: 'done', faces: 0, file: null, coverage })
        return
      }
      setSource({ file, tracks })
      await render(file, tracks, coverage, abort)
    })

  const rerender = () => {
    if (source) run((abort) => render(source.file, source.tracks, coverage, abort))
  }

  const coveragePicker = (
    <div className="coverage" role="radiogroup" aria-label="遮住範圍">
      <span>遮住範圍</span>
      {(['eyes', 'face'] as const).map((c) => (
        <button key={c} role="radio" aria-checked={coverage === c} className={coverage === c ? 'chip on' : 'chip'} onClick={() => setCoverage(c)}>
          {COVERAGE_LABEL[c]}
        </button>
      ))}
    </div>
  )

  const cancel = () => {
    abortRef.current?.abort()
    setStage({ name: 'idle' })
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
              {stage.name === 'analyzing' ? '找臉中' : '打馬賽克中'} {Math.round(stage.progress * 100)}%
            </p>
            <progress max={1} value={stage.progress} />
            <p className="muted small">
              {stage.name === 'analyzing'
                ? '第 1 步，共 2 步：逐格找出影片裡的臉'
                : `第 2 步，共 2 步：替 ${stage.faces} 張臉打上馬賽克並輸出影片`}
            </p>
            <p className="muted small">處理期間請不要切換 App 或鎖定螢幕</p>
            <button className="mark" onClick={cancel}>
              取消
            </button>
          </div>
        ) : (
          <label className="drop">
            <span className="big">選一支影片</span>
            <span className="muted">影片裡所有人的臉都會自動打上馬賽克</span>
            <span className="muted small">最長 {formatTime(MAX_SECONDS)}，輸出最高 1080p</span>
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

      {(stage.name === 'idle' || stage.name === 'done') && coveragePicker}
      {stage.name === 'idle' && coverage === 'eyes' && (
        <p className="muted small">只遮眼睛比較自然，但認識的人仍可能認出來。要確實保護路人，請選「整張臉」。</p>
      )}

      {stage.name === 'done' && (
        <>
          {stage.file ? (
            <>
              <p className="status">
                找到 {stage.faces} 張臉，全部打上了馬賽克（{COVERAGE_LABEL[stage.coverage]}）
              </p>
              {coverage !== stage.coverage && source && (
                <button className="save secondary" onClick={rerender}>
                  改成「{COVERAGE_LABEL[coverage]}」重新輸出
                </button>
              )}
              <p className="muted small">
                同一個人離開畫面又回來，可能會被算成兩張臉。自動偵測可能有漏網之魚，儲存前請把影片看過一遍。
              </p>
              <button className="save" onClick={async () => showDone(await deliverFiles([stage.file!]))}>
                儲存影片
              </button>
            </>
          ) : (
            <p className="status">影片裡沒有找到臉，不需要打馬賽克。</p>
          )}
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
        </>
      )}

      {toast}
    </>
  )
}
