// First-visit introduction: a tap-to-hide demo, then a way to try the real tool on a sample.
// The demo is a drawing so the repo never holds photos of real people.

import { useEffect, useState } from 'react'

const KEY = 'lightmask.intro'
// An AI-generated group photo served from public/. The sample button shows only once it exists.
export const SAMPLE_PHOTO = '/sample.jpg'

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

// Same-site check only: a missing file comes back as the app page, so look at the type.
function useSampleAvailable() {
  const [ok, setOk] = useState(false)
  useEffect(() => {
    let live = true
    fetch(SAMPLE_PHOTO, { method: 'HEAD' })
      .then((r) => live && setOk(r.ok && (r.headers.get('content-type') ?? '').startsWith('image/')))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])
  return ok
}

type Person = { x: number; skin: string; body: string }
const PEOPLE: Person[] = [
  { x: 72, skin: '#c9b29e', body: '#7a6f66' },
  { x: 168, skin: '#d8c0aa', body: '#4f5d6b' },
]
const BLOCK = '#e8833a'

function Scene({ hidden, onTap }: { hidden: Set<number>; onTap: (i: number) => void }) {
  return (
    <svg viewBox="0 0 240 150" className="intro-scene" role="img" aria-label="兩個人的示意圖，點一下其中一個人讓他隱身">
      <rect width="240" height="150" fill="#dfe6ea" />
      <rect y="118" width="240" height="32" fill="#cfd7d2" />
      {PEOPLE.map((p, i) => {
        const off = hidden.has(i)
        return (
          <g
            key={i}
            className={`intro-person${off ? ' off' : ''}`}
            onClick={() => onTap(i)}
            role="button"
            aria-pressed={off}
            aria-label={off ? '恢復這個人' : '讓這個人隱身'}
            style={{ transformOrigin: `${p.x}px 110px` }}
          >
            {/* Bigger invisible target for fingers. */}
            <rect x={p.x - 34} y={36} width={68} height={114} fill="transparent" />
            <path d={`M${p.x - 30} 150 Q${p.x - 30} 96 ${p.x} 96 Q${p.x + 30} 96 ${p.x + 30} 150 Z`} fill={off ? BLOCK : p.body} />
            <circle cx={p.x} cy={70} r={19} fill={off ? BLOCK : p.skin} />
          </g>
        )
      })}
      {hidden.size === 0 && (
        <circle className="intro-ping" cx={PEOPLE[1].x} cy={100} r={26} fill="none" stroke="#111" strokeWidth="2" />
      )}
    </svg>
  )
}

export function Intro({ onClose, onSample }: { onClose: () => void; onSample: () => void }) {
  const [hidden, setHidden] = useState<Set<number>>(new Set())
  const sample = useSampleAvailable()
  const tap = (i: number) =>
    setHidden((h) => {
      const next = new Set(h)
      if (next.has(i)) next.delete(i)
      else next.add(i)
      return next
    })
  const done = (then: () => void) => () => {
    rememberSeen()
    then()
  }
  return (
    <section className="intro" aria-label="功能介紹">
      <h2 className="intro-title">發文前修圖、遮路人，照片不離開你的裝置</h2>
      <Scene hidden={hidden} onTap={tap} />
      <p className="intro-caption" aria-live="polite">
        {hidden.size === 0 ? '點一下不想入鏡的人 👆' : '這就是「隱身」。你的照片也能這樣處理，再點一次可以恢復。'}
      </p>
      <p className="muted small">還能一鍵補光（底片、直閃、夜拍救援），或自動幫臉打馬賽克。全部在瀏覽器裡完成，不上傳、不用註冊。</p>
      <div className="intro-actions">
        {sample && (
          <button className="big" onClick={done(onSample)}>
            用範例照片試試
          </button>
        )}
        <button className={sample ? 'big ghost' : 'big'} onClick={done(onClose)}>
          {sample ? '用我的照片' : '開始使用'}
        </button>
      </div>
    </section>
  )
}
