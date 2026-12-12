import { lazy, Suspense, useState } from 'react'
import { Intro, introSeen, SAMPLE_PHOTO } from './Intro'
import { OfflineCard } from './OfflineCard'
import { PrivacyPage } from './PrivacyPage'
import { PhotoTool } from './photo/PhotoTool'
import './App.css'

// The video code is large; load it only when the tab is opened.
const VideoTool = lazy(() => import('./video/VideoTool').then((m) => ({ default: m.VideoTool })))
type Tab = 'photo' | 'video'

export default function App() {
  const [tab, setTab] = useState<Tab>('photo')
  const [videoOpened, setVideoOpened] = useState(false)
  const [privacy, setPrivacy] = useState(false)
  const [intro, setIntro] = useState(() => !introSeen())
  const [sample, setSample] = useState<{ file: File; n: number }>()
  const openSample = async () => {
    setIntro(false)
    setTab('photo')
    try {
      const blob = await (await fetch(SAMPLE_PHOTO)).blob()
      setSample((s) => ({ file: new File([blob], 'sample.jpg', { type: blob.type }), n: (s?.n ?? 0) + 1 }))
    } catch {
      // Offline without the sample cached: they can still pick their own photo.
    }
  }

  return (
    <main className="app">
      <header className="masthead">
        <h1 className="wordmark">LIGHTMASK</h1>
        <span className="eyebrow">ON-DEVICE · 不上傳</span>
      </header>
      {intro && !privacy && <Intro onClose={() => setIntro(false)} onSample={openSample} />}
      <nav className="tabs" role="tablist" hidden={privacy}>
        <button role="tab" aria-selected={tab === 'photo'} className={tab === 'photo' ? 'on' : ''} onClick={() => setTab('photo')}>
          照片
        </button>
        <button role="tab" aria-selected={tab === 'video'} className={tab === 'video' ? 'on' : ''} onClick={() => {
            setTab('video')
            setVideoOpened(true)
          }}>
          影片
        </button>
      </nav>

      {privacy && (
        <PrivacyPage
          onClose={() => {
            setPrivacy(false)
            window.scrollTo({ top: 0 })
          }}
        />
      )}
      {/* Both stay mounted so switching tabs keeps your work. */}
      <div hidden={privacy || tab !== 'photo'}>
        <PhotoTool sample={sample} />
      </div>
      <div hidden={privacy || tab !== 'video'}>
        {videoOpened && (
          <Suspense fallback={<p className="muted small">載入中…</p>}>
            <VideoTool />
          </Suspense>
        )}
      </div>

      <footer className="colophon">
        <span className="eyebrow">PROCESSED ON YOUR PHONE · NOTHING IS UPLOADED</span>
        <span className="muted small">照片和影片只在你的裝置上處理，不會上傳到任何地方。</span>
        <button
          className="link colophon-link"
          onClick={() => {
            setPrivacy(true)
            window.scrollTo({ top: 0 })
          }}
        >
          隱私說明
        </button>
        <button
          className="link colophon-link"
          onClick={() => {
            setPrivacy(false)
            setIntro(true)
            window.scrollTo({ top: 0 })
          }}
        >
          功能介紹
        </button>
        <OfflineCard />
      </footer>
    </main>
  )
}
