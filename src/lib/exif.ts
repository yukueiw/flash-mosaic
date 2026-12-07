// Keeps the capture date when a photo is re-saved, so it lands on the right day
// in the camera roll. Only the date is copied: location, camera serials and the
// rest of the original metadata are deliberately dropped.
import exifr from 'exifr/dist/lite.esm.mjs'

export interface CaptureDate {
  /** EXIF format: "YYYY:MM:DD HH:MM:SS" (local time where it was taken) */
  date: string
  /** Time zone, e.g. "+08:00", when the camera recorded one */
  offset?: string
}

const EXIF_DATE = /^\d{4}:\d{2}:\d{2} \d{2}:\d{2}:\d{2}$/
const EXIF_OFFSET = /^[+-]\d{2}:\d{2}$/

export async function readCaptureDate(file: File): Promise<CaptureDate | null> {
  try {
    const tags = await exifr.parse(file, {
      // `pick` is not supported by the lite build; skip the blocks we never use instead.
      gps: false,
      interop: false,
      ifd1: false,
      reviveValues: false,
    })
    const date = String(tags?.DateTimeOriginal ?? tags?.CreateDate ?? '').trim()
    if (!EXIF_DATE.test(date)) return null
    const offset = String(tags?.OffsetTimeOriginal ?? '').trim()
    return { date, offset: EXIF_OFFSET.test(offset) ? offset : undefined }
  } catch {
    return null
  }
}

type Entry = { tag: number; text: string }

/** A minimal big-endian TIFF block: IFD0 (DateTime + pointer) and an Exif IFD. */
function buildTiff(info: CaptureDate): Uint8Array {
  const ascii = (s: string) => new TextEncoder().encode(s + '\0')
  const exifEntries: Entry[] = [
    { tag: 0x9003, text: info.date }, // DateTimeOriginal
    { tag: 0x9004, text: info.date }, // DateTimeDigitized
  ]
  if (info.offset) {
    exifEntries.push({ tag: 0x9010, text: info.offset }) // OffsetTime
    exifEntries.push({ tag: 0x9011, text: info.offset }) // OffsetTimeOriginal
  }

  const ifdSize = (n: number) => 2 + n * 12 + 4
  const ifd0At = 8
  const dateAt = ifd0At + ifdSize(2)
  const exifAt = dateAt + 20
  let dataAt = exifAt + ifdSize(exifEntries.length)

  const out = new Uint8Array(dataAt + exifEntries.reduce((n, e) => n + ascii(e.text).length, 0))
  const v = new DataView(out.buffer)
  out.set([0x4d, 0x4d], 0) // "MM"
  v.setUint16(2, 42)
  v.setUint32(4, ifd0At)

  const writeEntry = (at: number, tag: number, type: number, count: number, value: number) => {
    v.setUint16(at, tag)
    v.setUint16(at + 2, type)
    v.setUint32(at + 4, count)
    v.setUint32(at + 8, value)
  }

  // IFD0: DateTime (0x0132) and the pointer to the Exif IFD (0x8769), sorted by tag.
  v.setUint16(ifd0At, 2)
  writeEntry(ifd0At + 2, 0x0132, 2, 20, dateAt)
  writeEntry(ifd0At + 14, 0x8769, 4, 1, exifAt)
  v.setUint32(ifd0At + 26, 0)
  out.set(ascii(info.date), dateAt)

  v.setUint16(exifAt, exifEntries.length)
  exifEntries.forEach((e, i) => {
    const bytes = ascii(e.text)
    const at = exifAt + 2 + i * 12
    if (bytes.length <= 4) {
      writeEntry(at, e.tag, 2, bytes.length, 0)
      out.set(bytes, at + 8)
    } else {
      writeEntry(at, e.tag, 2, bytes.length, dataAt)
      out.set(bytes, dataAt)
      dataAt += bytes.length
    }
  })
  v.setUint32(exifAt + 2 + exifEntries.length * 12, 0)
  return out
}

/** Returns the JPEG with an Exif block holding only the capture date. */
export async function withCaptureDate(jpeg: Blob, info: CaptureDate | null): Promise<Blob> {
  if (!info) return jpeg
  const bytes = new Uint8Array(await jpeg.arrayBuffer())
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return jpeg

  const tiff = buildTiff(info)
  const header = new TextEncoder().encode('Exif\0\0')
  const length = 2 + header.length + tiff.length
  const app1 = new Uint8Array(2 + length)
  app1.set([0xff, 0xe1, length >> 8, length & 0xff], 0)
  app1.set(header, 4)
  app1.set(tiff, 4 + header.length)

  // Right after the JFIF block if there is one, otherwise right after the start marker.
  let insertAt = 2
  if (bytes[2] === 0xff && bytes[3] === 0xe0) insertAt = 4 + ((bytes[4] << 8) | bytes[5])
  return new Blob([bytes.subarray(0, insertAt), app1, bytes.subarray(insertAt)], { type: 'image/jpeg' })
}
