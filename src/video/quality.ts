import { canEncodeVideo, Quality } from 'mediabunny'

export type OutputQuality = 'standard' | 'high'

export interface QualityPreset {
  label: string
  detail: string
  /** Longest side of the output, in pixels. */
  maxEdge: number
  /** H.264 bitrate for 1080p at 30 fps; scaled for other sizes and frame rates. */
  bitrate1080: number
  /** Longest video this preset accepts, in seconds. */
  maxSeconds: number
}

// The whole output is held in memory until it is saved, so the bigger preset
// gets a shorter limit to keep phones from running out.
export const QUALITY: Record<OutputQuality, QualityPreset> = {
  standard: { label: '標準', detail: '最高 1080p，檔案較小', maxEdge: 1920, bitrate1080: 8_000_000, maxSeconds: 180 },
  high: { label: '高畫質', detail: '保留原解析度（最高 4K）', maxEdge: 3840, bitrate1080: 16_000_000, maxSeconds: 60 },
}

/** Output size for a source size, fitted to the preset, rounded to even numbers. */
export function outputSize(width: number, height: number, preset: QualityPreset) {
  const scale = Math.min(1, preset.maxEdge / Math.max(width, height))
  return { width: Math.round((width * scale) / 2) * 2, height: Math.round((height * scale) / 2) * 2 }
}

/**
 * Bits per second for the output. Never far above the source: re-encoding an
 * iPhone HEVC file as H.264 needs about 1.6x the bitrate to look the same,
 * and more than that only makes the file bigger.
 */
export function outputBitrate(width: number, height: number, fps: number, sourceBitrate: number, preset: QualityPreset) {
  const pixels = (width * height) / (1920 * 1080)
  let bitrate = preset.bitrate1080 * Math.pow(pixels, 0.95) * (fps > 40 ? 1.5 : 1)
  if (sourceBitrate > 0) bitrate = Math.min(bitrate, Math.max(sourceBitrate * 1.6, 2_000_000))
  return Math.round(bitrate / 1000) * 1000
}

/** Rough file size in MB (video + 192 kbps audio). */
export const estimateMB = (bitrate: number, seconds: number) => Math.ceil(((bitrate + 192_000) * seconds) / 8 / 1_000_000)

/** Whether this browser can encode H.264 at this size and bitrate. */
export async function canEncode(width: number, height: number, bitrate: number) {
  return canEncodeVideo('avc', { width, height, quality: new Quality({ bitrate }) })
}
