import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
  Quality,
  StreamTarget,
  VideoSampleSink,
  type Target,
} from 'mediabunny'
import type { FaceBox } from '../engine/renderer'
import { detectFaces, VIDEO_GRIDS } from '../face/detector'
import { findHeadsWithoutFaces } from '../face/people'
import { eyeBand, pixelate, type VideoStyle } from './mosaic'
import { peopleAt, SilhouettePainter } from './silhouette'
import { DiskFullError, DiskOutput } from './diskOutput'
import { canEncode, outputBitrate, outputSize, QUALITY, type OutputQuality } from './quality'
import { regionAt, relink, Tracker, type Track } from './tracker'

// The detector only needs a small picture; big frames just cost time.
const ANALYSIS_EDGE = 1280
// Look for faces this often; tracks fill in the frames between.
const ANALYSIS_STEP = 1 / 10

export interface VideoInfo {
  duration: number
  width: number
  height: number
  fps: number
  /** Video bits per second of the source, 0 if unknown. */
  bitrate: number
  /** iPhone videos are HDR by default; the output is always SDR. */
  hdr: boolean
}

export class VideoError extends Error {}

export async function readInfo(file: File): Promise<VideoInfo> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  try {
    const track = await input.getPrimaryVideoTrack()
    if (!track) throw new VideoError('這個檔案裡沒有影片')
    if (!(await track.canDecode())) throw new VideoError('這個瀏覽器無法讀取這種影片格式')
    const duration = await input.computeDuration()
    const stats = await track.computePacketStats(120)
    const hdr = await track.hasHighDynamicRange().catch(() => false)
    return {
      duration,
      width: track.displayWidth,
      height: track.displayHeight,
      fps: stats.averagePacketRate || 30,
      bitrate: stats.averageBitrate || 0,
      hdr,
    }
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

const thumbCanvas = document.createElement('canvas')
thumbCanvas.width = thumbCanvas.height = 96

function faceThumb(source: HTMLCanvasElement, f: FaceBox): string {
  const W = source.width
  const H = source.height
  // Square crop around the face with a little margin.
  const side = Math.max(f.width * W, f.height * H) * 1.3
  const cx = (f.x + f.width / 2) * W
  const cy = (f.y + f.height / 2) * H
  const ctx = thumbCanvas.getContext('2d')!
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, 96, 96)
  ctx.drawImage(source, cx - side / 2, cy - side / 2, side, side, 0, 0, 96, 96)
  return thumbCanvas.toDataURL('image/jpeg', 0.7)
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
    const tracker = new Tracker()
    // Biggest face seen so far per track: that crop becomes the thumbnail.
    const thumbArea = new Map<Track, number>()
    let nextTime = -Infinity

    for await (const sample of new VideoSampleSink(track).samples()) {
      try {
        if (signal.aborted) throw new DOMException('canceled', 'AbortError')
        if (sample.timestamp < nextTime) continue
        nextTime = sample.timestamp + ANALYSIS_STEP
        sample.draw(ctx, 0, 0, canvas.width, canvas.height)
        const faces = await detectFaces(canvas, canvas.width, canvas.height, VIDEO_GRIDS, 'full')
        if (faces === null) throw new VideoError('人臉偵測無法使用，請重新整理後再試')
        // People seen from the side, from behind or far away: cover their head.
        const heads = await findHeadsWithoutFaces(canvas, canvas.width, canvas.height, faces)
        const regions = [
          ...faces.map((f) => ({ face: f, eyes: eyeBand(f, canvas.width, canvas.height) })),
          ...heads.map((h) => ({ face: h, eyes: eyeBand(h, canvas.width, canvas.height, 'head') })),
        ]
        tracker.add(sample.timestamp, regions).forEach((t, i) => {
          const f = regions[i].face
          const area = f.width * f.height
          if (area > (thumbArea.get(t) ?? 0) * 1.2) {
            thumbArea.set(t, area)
            t.thumb = faceThumb(canvas, f)
          }
        })
        onProgress(Math.min(1, sample.timestamp / duration))
      } finally {
        sample.close()
      }
    }
    return relink(tracker.tracks)
  } finally {
    input.dispose()
  }
}

/** Pass 2: re-encode with every face in `tracks` pixelated; audio is copied as is. */
export async function exportVideo(
  file: File,
  info: VideoInfo,
  tracks: Track[],
  coverage: VideoStyle,
  quality: OutputQuality,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
  /** People left uncovered; silhouettes keep their pixels clear. */
  keptTracks: Track[] = [],
): Promise<Blob> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  // Stream into private storage when possible, so long videos never have to
  // fit in memory. The index goes at the end then, which players handle fine.
  const disk = await DiskOutput.create(`${Date.now()}.mp4`)
  const target: Target = disk ? new StreamTarget(disk.writable, { chunked: true, chunkSize: 4 * 1024 * 1024 }) : new BufferTarget()
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: disk ? false : 'in-memory' }), target })
  const videoTrack = await input.getPrimaryVideoTrack()
  if (!videoTrack) throw new VideoError('這個檔案裡沒有影片')

  let preset = QUALITY[quality]
  let size = outputSize(info.width, info.height, preset)
  let bitrate = outputBitrate(size.width, size.height, info.fps, info.bitrate, preset)
  // Some browsers cannot encode 4K H.264; fall back to the standard preset.
  if (quality === 'high' && !(await canEncode(size.width, size.height, bitrate))) {
    preset = QUALITY.standard
    size = outputSize(info.width, info.height, preset)
    bitrate = outputBitrate(size.width, size.height, info.fps, info.bitrate, preset)
  }
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const ctx = canvas.getContext('2d')!

  // Remembers people frame to frame (colours, exits); frames arrive in order.
  const painter = new SilhouettePainter()
  const conversion = await Conversion.init({
    input,
    output,
    tracks: 'primary',
    // Only the recording date goes into the new file. By default the input's
    // tags are copied, and a phone's video carries where it was filmed
    // (e.g. com.apple.quicktime.location.ISO6709) among them.
    tags: (input) => (input.date ? { date: input.date } : {}),
    video: {
      codec: 'avc',
      quality: new Quality({ bitrate }),
      forceTranscode: true,
      allowTransformationMetadata: false,
      processedWidth: canvas.width,
      processedHeight: canvas.height,
      process: async (sample) => {
        sample.draw(ctx, 0, 0, canvas.width, canvas.height)
        if (coverage === 'silhouette') {
          await painter.paint(ctx, peopleAt(tracks, keptTracks, sample.timestamp), sample.timestamp)
          return canvas
        }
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
  } catch (err) {
    disk?.abort()
    if (err instanceof DiskFullError || (err as Error)?.cause instanceof DiskFullError) {
      throw new VideoError('裝置的儲存空間不夠存這支影片，請清出一些空間，或改用標準畫質')
    }
    throw err
  } finally {
    signal.removeEventListener('abort', onAbort)
    input.dispose()
  }
  if (disk) return disk.finish('video/mp4')
  return new Blob([(target as BufferTarget).buffer!], { type: 'video/mp4' })
}
