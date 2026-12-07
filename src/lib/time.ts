/** Seconds as m:ss. */
export const formatTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

/** Seconds as m:ss.s, for trimming where a tenth of a second matters. */
export const formatPrecise = (s: number) => {
  const tenths = Math.floor(s * 10) / 10
  return `${Math.floor(tenths / 60)}:${(tenths % 60).toFixed(1).padStart(4, '0')}`
}
