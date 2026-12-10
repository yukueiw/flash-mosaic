import { lazy, Suspense, useState } from 'react'
import { OfflineCard } from './OfflineCard'
import { PhotoTool } from './photo/PhotoTool'
import './App.css'

// The video code is large; load it only when the tab is opened.
const VideoTool = lazy(() => import('./video/VideoTool').then((m) => ({ default: m.VideoTool })))
type Tab = 'photo' | 'video'

export default function App() {
  const [tab, setTab] = useState<Tab>('photo')
  const [videoOpened, setVideoOpened] = useState(false)

  return (
    <main className="app">
      <header className="masthead">
        <h1 className="wordmark">LIGHTMASK</h1>
        <span className="eyebrow">ON-DEVICE · 不上傳</span>
      </header>
      <nav className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'photo'} className={tab === 'photo' ? 'on' : ''} onClick={() => setTab('photo')}>
          照片閃光燈
        </button>
        <button role="tab" aria-selected={tab === 'video'} className={tab === 'video' ? 'on' : ''} onClick={() => {
            setTab('video')
            setVideoOpened(true)
          }}>
          影片馬賽克
        </button>
      </nav>

      {/* Both stay mounted so switching tabs keeps your work. */}
      <div hidden={tab !== 'photo'}>
        <PhotoTool />
      </div>
      <div hidden={tab !== 'video'}>
        {videoOpened && (
          <Suspense fallback={<p className="muted small">載入中…</p>}>
            <VideoTool />
          </Suspense>
        )}
      </div>

      <footer className="colophon">
        <span className="eyebrow">PROCESSED ON YOUR PHONE · NOTHING IS UPLOADED</span>
        <span className="muted small">照片和影片只在你的裝置上處理，不會上傳到任何地方。</span>
        <OfflineCard />
      </footer>
    </main>
  )
}
