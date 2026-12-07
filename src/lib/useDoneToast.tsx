import { useRef, useState } from 'react'

/**
 * A short 完成 ✓ after the share sheet closes. The browser never says which
 * action was picked, so the wording stays neutral; nothing shows on cancel.
 */
export function useDoneToast() {
  const [visible, setVisible] = useState(false)
  const timer = useRef(0)

  const show = (ok: boolean) => {
    if (!ok) return
    clearTimeout(timer.current)
    setVisible(true)
    timer.current = window.setTimeout(() => setVisible(false), 2000)
  }

  const toast = visible ? (
    <div className="toast" role="status">
      完成 ✓
    </div>
  ) : null

  return [show, toast] as const
}
