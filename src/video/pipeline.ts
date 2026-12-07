import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  VideoSampleSink,
} from 'mediabunny'
import { detectFaces, VIDEO_GRIDS } from '../face/detector'
import { eyeBand, pixelate, type Coverage } from './mosaic'
import { buildTracks, regionAt, type FrameFaces, type Track } from './tracker'

export const MAX_SECONDS = 180
// Output is capped at 1080p so phones can keep up.
const MAX_OUTPUT_EDGE = 1920
// The detector only needs a small picture; big frames just cost time.
const ANALYSIS_EDGE = 1280
// Look for faces this often; tracks fill in the frames between.
const ANALYSIS_STEP = 1 / 10

export interface VideoInfo {
  duration: number
  width: number
  height: number
}

export class VideoError extends Error {}

export async function readInfo(file: File): Promise<VideoInfo> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  try {
    const track = await input.getPrimaryVideoTrack()
    if (!track) throw new VideoError('這個檔案裡沒有影片')
    if (!(await track.canDecode())) throw new VideoError('這個瀏覽器無法讀取這種影片格式')
    const duration = await input.computeDuration()
    return { duration, width: track.displayWidth, height: track.displayHeight }
  } finally {
    input.dispose()
  }
}

function fitCanvas(width: number, height: number, maxEdge: number) {
  const scale = Math.min(1, maxEdge / Math.max(width, height))
  const canvas = document.createElement('canvas')
  // Video encoders want even sizes.
  canvas.width = Math.round((width * scale) / 2) * 2
  canvas.height = Math.round((height * scale) / 2) * 2
  return canvas
}

/** Pass 1: find faces about 10 times a second and link them into tracks. */
export async function analyze(
  file: File,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
): Promise<Track[]> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  try {
    const track = await input.getPrimaryVideoTrack()
    if (!track) throw new VideoError('這個檔案裡沒有影片')
    const duration = await input.computeDuration()
    const canvas = fitCanvas(track.displayWidth, track.displayHeight, ANALYSIS_EDGE)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    const frames: FrameFaces[] = []
    let nextTime = -Infinity

    for await (const sample of new VideoSampleSink(track).samples()) {
      try {
        if (signal.aborted) throw new DOMException('canceled', 'AbortError')
        if (sample.timestamp < nextTime) continue
        nextTime = sample.timestamp + ANALYSIS_STEP
        sample.draw(ctx, 0, 0, canvas.width, canvas.height)
        const faces = await detectFaces(canvas, canvas.width, canvas.height, VIDEO_GRIDS)
        if (faces === null) throw new VideoError('人臉偵測無法使用，請重新整理後再試')
        frames.push({
          time: sample.timestamp,
          faces: faces.map((f) => ({ face: f, eyes: eyeBand(f, canvas.width, canvas.height) })),
        })
        onProgress(Math.min(1, sample.timestamp / duration))
      } finally {
        sample.close()
      }
    }
    return buildTracks(frames)
  } finally {
    input.dispose()
  }
}

/** Pass 2: re-encode with every face in `tracks` pixelated; audio is copied as is. */
export async function exportVideo(
  file: File,
  tracks: Track[],
  coverage: Coverage,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
): Promise<Blob> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  const target = new BufferTarget()
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target })
  const videoTrack = await input.getPrimaryVideoTrack()
  if (!videoTrack) throw new VideoError('這個檔案裡沒有影片')

  const canvas = fitCanvas(videoTrack.displayWidth, videoTrack.displayHeight, MAX_OUTPUT_EDGE)
  const ctx = canvas.getContext('2d')!

  const conversion = await Conversion.init({
    input,
    output,
    tracks: 'primary',
    video: {
      codec: 'avc',
      quality: QUALITY_HIGH,
      forceTranscode: true,
      allowTransformationMetadata: false,
      processedWidth: canvas.width,
      processedHeight: canvas.height,
      process: (sample) => {
        sample.draw(ctx, 0, 0, canvas.width, canvas.height)
        const regions = tracks.map((t) => regionAt(t, sample.timestamp)).filter((r) => r !== null)
        pixelate(ctx, regions.map((r) => (coverage === 'eyes' ? r.eyes : r.face)), coverage)
        return canvas
      },
    },
  })
  if (!conversion.isValid) {
    console.warn(conversion.discardedTracks)
    throw new VideoError('這個瀏覽器無法輸出影片，請改用最新版 Safari 或 Chrome')
  }
  conversion.onProgress = (p) => onProgress(p)
  const onAbort = () => void conversion.cancel()
  signal.addEventListener('abort', onAbort)
  try {
    await conversion.execute()
  } finally {
    signal.removeEventListener('abort', onAbort)
    input.dispose()
  }
  return new Blob([target.buffer!], { type: 'video/mp4' })
}
