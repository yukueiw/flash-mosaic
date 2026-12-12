// First-visit introduction: what LightMask does, in three before/after cards.
// The pictures are simple drawings so the repo never holds photos of real people.

import { useId, type ReactNode } from 'react'

const KEY = 'lightmask.intro'

export function introSeen(): boolean {
  try {
    return localStorage.getItem(KEY) === 'seen'
  } catch {
    return false
  }
}

function rememberSeen() {
  try {
    localStorage.setItem(KEY, 'seen')
  } catch {
    // Private browsing: the intro shows again next time, which is fine.
  }
}

// One generic figure: head and shoulders.
function Figure({ x, skin, body }: { x: number; skin: string; body: string }) {
  return (
    <g>
      <path d={`M${x - 18} 80 Q${x - 18} 52 ${x} 52 Q${x + 18} 52 ${x + 18} 80 Z`} fill={body} />
      <circle cx={x} cy={38} r={11} fill={skin} />
    </g>
  )
}

function Split({ before, after }: { before: ReactNode; after: ReactNode }) {
  const id = 'c' + useId().replace(/[^a-zA-Z0-9]/g, '')
  return (
    <svg viewBox="0 0 120 80" className="intro-pic" aria-hidden="true">
      <clipPath id={`${id}l`}>
        <rect x="0" y="0" width="60" height="80" />
      </clipPath>
      <clipPath id={`${id}r`}>
        <rect x="60" y="0" width="60" height="80" />
      </clipPath>
      <g clipPath={`url(#${id}l)`}>{before}</g>
      <g clipPath={`url(#${id}r)`}>{after}</g>
      <line x1="60" y1="0" x2="60" y2="80" stroke="#fff" strokeWidth="1.5" />
    </svg>
  )
}

const FlashPic = () => (
  <Split
    before={
      <>
        <rect width="120" height="80" fill="#4a4741" />
        <Figure x={60} skin="#8a7564" body="#3a3a3a" />
      </>
    }
    after={
      <>
        <rect width="120" height="80" fill="#2b2a28" />
        <Figure x={60} skin="#f3e2d3" body="#555" />
      </>
    }
  />
)

const MosaicPic = () => {
  const cells = []
  const tones = ['#c9b29e', '#b49a85', '#d8c4b2', '#a88d78']
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 4; j++)
      cells.push(<rect key={`${i}-${j}`} x={60 + i * 6 - 12} y={26 + j * 6} width="6" height="6" fill={tones[(i + j * 3) % 4]} />)
  return (
    <Split
      before={
        <>
          <rect width="120" height="80" fill="#e6ded1" />
          <Figure x={60} skin="#c9b29e" body="#6b6b6b" />
        </>
      }
      after={
        <>
          <rect width="120" height="80" fill="#e6ded1" />
          <Figure x={60} skin="#c9b29e" body="#6b6b6b" />
          {cells}
        </>
      }
    />
  )
}

const SilhouettePic = () => (
  // No split here: one picture, the passer-by already turned into a colour block.
  <svg viewBox="0 0 120 80" className="intro-pic" aria-hidden="true">
    <rect width="120" height="80" fill="#dfe6ea" />
    <Figure x={40} skin="#c9b29e" body="#7a6f66" />
    <Figure x={84} skin="#e8833a" body="#e8833a" />
  </svg>
)

const CARDS = [
  { pic: <FlashPic />, title: '補光濾鏡', text: '底片、直閃、夜拍救援，一鍵補光' },
  { pic: <MosaicPic />, title: '自動遮臉', text: '找出照片和影片裡的臉，打上馬賽克' },
  { pic: <SilhouettePic />, title: '隱身', text: '把路人換成色塊，只留下你想留的人' },
]

export function Intro({ onClose }: { onClose: () => void }) {
  const close = () => {
    rememberSeen()
    onClose()
  }
  return (
    <section className="intro" aria-label="功能介紹">
      <h2 className="intro-title">發文前修圖、遮路人，照片不離開你的裝置</h2>
      <div className="intro-cards">
        {CARDS.map((c) => (
          <div className="intro-card" key={c.title}>
            {c.pic}
            <strong>{c.title}</strong>
            <span className="muted">{c.text}</span>
          </div>
        ))}
      </div>
      <p className="muted small">全部在瀏覽器裡完成，不上傳、不用註冊，也不用裝 App。</p>
      <button className="big" onClick={close}>
        開始使用
      </button>
    </section>
  )
}
