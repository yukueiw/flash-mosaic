import { useEffect, useState } from 'react'
import { ALL_MODELS, ensureModels, missing, progressText, type Progress } from './lib/models'

/**
 * 離線使用: download every model now (about 100 MB), so the site works
 * without a connection and nothing waits on a download later.
 */
export function OfflineCard() {
  const [state, setState] = useState<'checking' | 'missing' | 'downloading' | 'ready' | 'failed' | 'unsupported'>('checking')
  const [progress, setProgress] = useState<Progress | null>(null)

  useEffect(() => {
    let live = true
    if (!('serviceWorker' in navigator) || !('caches' in window)) {
      queueMicrotask(() => live && setState('unsupported'))
      return
    }
    missing(ALL_MODELS)
      .then((m) => live && setState(m.length === 0 ? 'ready' : 'missing'))
      .catch(() => live && setState('missing'))
    return () => {
      live = false
    }
  }, [])

  const download = async () => {
    setState('downloading')
    try {
      // The video screen's code loads only when opened; fetch it now so the
      // service worker keeps it too.
      await import('./video/VideoTool')
      await ensureModels(ALL_MODELS, setProgress)
      setState('ready')
    } catch {
      setState('failed')
    }
  }

  if (state === 'checking' || state === 'unsupported') return null
  return (
    <div className="offline-card">
      <span className="eyebrow">OFFLINE · 離線使用</span>
      {state === 'ready' ? (
        <span className="muted small">所有模型都已存在這支手機上，沒有網路也能用。</span>
      ) : state === 'downloading' ? (
        <>
          <span className="muted small">下載中 {progress ? progressText(progress) : '準備中'}</span>
          <progress max={progress?.total || 1} value={progress?.total ? progress.loaded : 0} />
        </>
      ) : (
        <>
          <span className="muted small">
            {state === 'failed' ? '下載中斷了，請確認網路再試一次。' : '先把所有模型（約 100 MB）存到手機，之後沒網路也能用，也不用等下載。建議連 Wi-Fi。'}
          </span>
          <button className="chip" onClick={download}>
            {state === 'failed' ? '再試一次' : '下載全部模型'}
          </button>
        </>
      )}
    </div>
  )
}
