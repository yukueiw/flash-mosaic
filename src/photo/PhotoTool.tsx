import { useCallback, useEffect, useRef, useState } from 'react'
import { FlashRenderer, type FaceBox } from '../engine/renderer'
import { detectFaces, overlapRatio, type DetectedFace } from '../face/detector'
import { detectPeople } from '../face/people'
import { findPersonAt, outlineLog, outlinePerson, type Outline } from '../face/segment'
import { ensureModels, missing, MODEL_SETS, progressText, type Progress } from '../lib/models'
import { FaceEditor } from '../face/FaceEditor'
import { newFaceId, type Face } from '../face/faces'
import { FILTERS, resolveParams } from '../filters'
import { BATCH_LIMIT, runBatch, type BatchResult } from '../lib/batch'
import { readCaptureDate, withCaptureDate, type CaptureDate } from '../lib/exif'
import { baseName, deliverFiles, loadBitmap, MAX_EDGE } from '../lib/image'
import { useDoneToast } from '../lib/useDoneToast'
import { applyMask, buildTargets, drawSilhouette, mainSubject, maskCovers, MASK_STYLES, outlineAt, PASTELS, targetAt, type MaskStyle, type MaskTarget } from './masks'

/**
 * Small people close together share one crop (one encode, ~2–3 s saved per
 * person): grouped while the shared crop stays within 1024 photo pixels, so
 * no one loses detail compared with a crop of their own.
 */
function sharedRegions(targets: MaskTarget[], W: number, H: number): Map<number, { key: string; box: FaceBox }> {
  const out = new Map<number, { key: string; box: FaceBox }>()
  const free = [...targets].sort((a, b) => b.body.width * b.body.height - a.body.width * a.body.height)
  const longSide = (b: FaceBox) => Math.max(b.width * W, b.height * H)
  while (free.length > 0) {
    const seed = free.shift()!
    let box = seed.body
    const members = [seed]
    for (let i = 0; i < free.length; i++) {
      const t = free[i]
      const x = Math.min(box.x, t.body.x)
      const y = Math.min(box.y, t.body.y)
      const u = { x, y, width: Math.max(box.x + box.width, t.body.x + t.body.width) - x, height: Math.max(box.y + box.height, t.body.y + t.body.height) - y }
      if (longSide(u) <= 1024) {
        box = u
        members.push(t)
        free.splice(i--, 1)
      }
    }
    if (members.length > 1) for (const m of members) out.set(m.id, { key: `g${seed.id}`, box })
  }
  return out
}

/** Ray casting: is the point (0..1 coords) inside the loop? */
function pointInLoop(loop: { x: number; y: number }[], x: number, y: number): boolean {
  let inside = false
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i]
    const b = loop[j]
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

/** The outline with everything outside the loop removed. */
function clipToLoop(outline: Outline, loop: { x: number; y: number }[]): Outline {
  const { rect, mask } = outline
  const c = document.createElement('canvas')
  c.width = mask.width
  c.height = mask.height
  const ctx = c.getContext('2d')!
  ctx.drawImage(mask, 0, 0)
  ctx.globalCompositeOperation = 'destination-in'
  ctx.beginPath()
  loop.forEach((p, i) => {
    const px = ((p.x - rect.x) / rect.width) * c.width
    const py = ((p.y - rect.y) / rect.height) * c.height
    if (i === 0) ctx.moveTo(px, py)
    else ctx.lineTo(px, py)
  })
  ctx.closePath()
  ctx.fill()
  return { rect, mask: c }
}

/** Rough seconds to outline everyone: one encode (~2.5 s on a recent iPhone) per crop. */
function estimateSeconds(targets: MaskTarget[], W: number, H: number): number {
  const regions = sharedRegions(targets, W, H)
  const crops = new Set(targets.map((t) => regions.get(t.id)?.key ?? `#${t.id}`)).size
  return Math.max(5, Math.round((crops * 2.5) / 5) * 5)
}

/** A drawn example of the effect (no real people): pastel passers-by, the subject kept. */
function SilhouettePreview() {
  return (
    <svg className="sil-preview" viewBox="0 0 120 90" aria-hidden="true">
      <rect width="120" height="90" fill="#DCE6EE" />
      <rect y="62" width="120" height="28" fill="#CFC8BC" />
      <g fill="#A9CDF5">
        <circle cx="18" cy="38" r="5" />
        <rect x="12" y="44" width="12" height="26" rx="5" />
      </g>
      <g fill="#F5B5D3">
        <circle cx="96" cy="42" r="4" />
        <rect x="91" y="47" width="10" height="20" rx="4" />
      </g>
      <g fill="#F7E08A">
        <circle cx="106" cy="44" r="3" />
        <rect x="102" y="48" width="8" height="16" rx="3" />
      </g>
      <g fill="#3A3A3A">
        <circle cx="58" cy="30" r="8" />
        <rect x="48" y="40" width="20" height="40" rx="7" />
      </g>
      <circle cx="58" cy="30" r="8" fill="#E9C9A8" opacity="0.9" />
    </svg>
  )
}

// A press shorter than this is a tap (switch a person); longer shows the original.
const HOLD_MS = 220
// Add ?debug=1 to the address to see what the outline model did.
const DEBUG = new URLSearchParams(location.search).has('debug')

type Detection = 'idle' | 'detecting' | 'done' | 'off'

interface Batch {
  total: number
  done: number
  skipped: number
  look: string
  result?: BatchResult
}

export function PhotoTool({ sample }: { sample?: { file: File; n: number } } = {}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const rendererRef = useRef<FlashRenderer | null>(null)
  const fileNameRef = useRef('photo')
  const captureRef = useRef<CaptureDate | null>(null)
  // The untouched photo, for finding people's outlines (the WebGL canvas holds the filtered one).
  const sourceRef = useRef<HTMLCanvasElement | null>(null)
  const maskCanvasRef = useRef<HTMLCanvasElement>(null)
  const pressRef = useRef<{ timer: number; x: number; y: number; px: number; py: number } | null>(null)
  // Two-finger pinch to zoom and pan the photo, for people too small to tap or circle.
  const [zoom, setZoom] = useState({ s: 1, tx: 0, ty: 0 })
  const viewportRef = useRef<HTMLDivElement>(null)
  const pointersRef = useRef(new Map<number, { x: number; y: number }>())
  const pinchRef = useRef<{ d0: number; m0: { x: number; y: number }; s0: number; tx0: number; ty0: number } | null>(null)
  // People found when the photo opened; targets are rebuilt from these when faces are marked by hand.
  const peopleRef = useRef<FaceBox[]>([])

  const [hasImage, setHasImage] = useState(false)
  const [filterId, setFilterId] = useState(FILTERS[0].id)
  const [strength, setStrength] = useState(FILTERS[0].defaultStrength)
  const [comparing, setComparing] = useState(false)
  const [faces, setFaces] = useState<Face[]>([])
  const [detection, setDetection] = useState<Detection>('idle')
  const [editing, setEditing] = useState(false)
  const [aspect, setAspect] = useState(1)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [batch, setBatch] = useState<Batch | null>(null)
  const [maskStyle, setMaskStyle] = useState<MaskStyle>('none')
  const [targets, setTargets] = useState<MaskTarget[]>([])
  const [kept, setKept] = useState<Set<number>>(new Set())
  const [outlines, setOutlines] = useState<Map<number, Outline>>(new Map())
  // Looking for the person under a tap, and whether the last tap found no one.
  const [adding, setAdding] = useState(false)
  // Dragging a loop around someone or something outlines it.
  const [lassoPath, setLassoPath] = useState<{ x: number; y: number }[] | null>(null)
  const lassoRef = useRef<{ x: number; y: number }[] | null>(null)
  const [addMiss, setAddMiss] = useState(false)
  const masking = maskStyle !== 'none' && targets.length > 0
  // Silhouettes take a few seconds a person, so the user chooses first:
  // outline everyone found ('auto'), or only whom they circle or tap ('manual').
  const [silMode, setSilMode] = useState<'ask' | 'auto' | 'manual'>('ask')
  const [photoSize, setPhotoSize] = useState({ w: 1, h: 1 })
  // The silhouette models (~50 MB the first time), downloaded with progress
  // once the user picks a silhouette mode; outlining waits for them.
  const [samProgress, setSamProgress] = useState<Progress | null>(null)
  const [samReady, setSamReady] = useState(false)
  const [samError, setSamError] = useState(false)
  // Whether the silhouette models still need downloading (shows the Wi-Fi note).
  const [samFirstTime, setSamFirstTime] = useState(false)
  useEffect(() => {
    let live = true
    missing(MODEL_SETS.photoSilhouette)
      .then((m) => live && setSamFirstTime(m.length > 0))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [samReady])
  useEffect(() => {
    if (maskStyle !== 'silhouette' || silMode === 'ask' || samReady) return
    let live = true
    ensureModels(MODEL_SETS.photoSilhouette, (p) => {
      if (!live) return
      setSamProgress(p)
      setSamError(false)
    })
      .then(() => live && setSamReady(true))
      .catch(() => live && setSamError(true))
    return () => {
      live = false
    }
  }, [maskStyle, silMode, samReady])
  // The how-to line shows until dismissed once (remembered on this device if storage works).
  const [showHowTo, setShowHowTo] = useState(() => {
    try {
      return localStorage.getItem('lightmask.silhouette-howto') !== 'seen'
    } catch {
      return true
    }
  })
  const dismissHowTo = () => {
    setShowHowTo(false)
    try {
      localStorage.setItem('lightmask.silhouette-howto', 'seen')
    } catch {
      // Private browsing: it shows again next time, which is fine.
    }
  }
  const wanted = (t: MaskTarget) => silMode === 'auto' || !!t.taps || !!t.lasso
  // Still working out someone's outline for the silhouette style.
  const outlining = maskStyle === 'silhouette' && targets.some((t) => wanted(t) && !outlines.has(t.id))
  // Undo for silhouette edits: snapshots of who is masked, kept and outlined.
  const historyRef = useRef<{ targets: MaskTarget[]; kept: Set<number>; outlines: Map<number, Outline> }[]>([])
  const [canUndo, setCanUndo] = useState(false)
  const [showDone, toast] = useDoneToast()

  const filter = FILTERS.find((f) => f.id === filterId) ?? FILTERS[0]

  // Created on first use so a missing WebGL shows an error instead of a blank page.
  const getRenderer = useCallback((): FlashRenderer | null => {
    if (!rendererRef.current && canvasRef.current) {
      try {
        rendererRef.current = new FlashRenderer(canvasRef.current)
      } catch (e) {
        setError((e as Error).message)
      }
    }
    return rendererRef.current
  }, [])

  useEffect(() => {
    const renderer = rendererRef.current
    if (!hasImage || !renderer) return
    renderer.setFaces(faces)
    renderer.render(resolveParams(filter), comparing ? 0 : strength / 100)
    // MASK goes on a second canvas over the filtered photo, the one that is saved.
    const out = maskCanvasRef.current
    if (out && masking && !comparing) {
      // Resizing a canvas reallocates it (tens of MB for a phone photo); only when the size changes.
      if (out.width !== renderer.canvas.width || out.height !== renderer.canvas.height) {
        out.width = renderer.canvas.width
        out.height = renderer.canvas.height
      }
      const ctx = out.getContext('2d')!
      ctx.clearRect(0, 0, out.width, out.height)
      ctx.drawImage(renderer.canvas, 0, 0)
      applyMask(ctx, maskStyle, targets, kept, outlines)
      // Preview only (saving redraws without this): a light veil over people
      // kept, so a tap that keeps someone visibly does something.
      if (maskStyle === 'silhouette') {
        for (const t of targets) {
          const o = outlines.get(t.id)
          if (o && kept.has(t.id)) drawSilhouette(ctx, o, 'rgba(255, 255, 255, 0.35)')
        }
      }
    }
  }, [hasImage, filter, strength, comparing, faces, masking, maskStyle, targets, kept, outlines])

  // Outlines are only needed for the silhouette style; work them out once per
  // photo, one person at a time, showing each as it is done. A ref holds the
  // outlines so that finishing one person does not restart the loop.
  const outlinesRef = useRef(outlines)
  useEffect(() => {
    outlinesRef.current = outlines
  }, [outlines])
  useEffect(() => {
    const source = sourceRef.current
    if (maskStyle !== 'silhouette' || silMode === 'ask' || !samReady || !source || targets.length === 0) return
    let cancelled = false
    const todo = targets.filter((t) => silMode === 'auto' || t.taps || t.lasso)
    const regions = sharedRegions(todo, source.width, source.height)
    void (async () => {
      // Group by shared crop so each crop is encoded once, back to back.
      const order = [...todo].sort((a, b) => (regions.get(a.id)?.key ?? `#${a.id}`).localeCompare(regions.get(b.id)?.key ?? `#${b.id}`))
      for (const t of order) {
        if (cancelled) return
        if (outlinesRef.current.has(t.id)) continue
        const faceOf = (o: MaskTarget) => (o.guessed ? null : o.face)
        const others = targets.filter((o) => o.id !== t.id).map((o) => ({ body: o.body, face: faceOf(o), taps: o.taps }))
        outlineLog.push(`#${t.id}${t.guessed ? ' (no face seen)' : ''}:`)
        let outline = await outlinePerson(source, source.width, source.height, t.body, faceOf(t), others, t.taps ?? [], regions.get(t.id)?.box ?? null)
        if (t.lasso) outline = clipToLoop(outline, t.lasso)
        if (cancelled) return
        outlinesRef.current = new Map(outlinesRef.current).set(t.id, outline)
        setOutlines(outlinesRef.current)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [maskStyle, targets, silMode, samReady])

  const openFile = useCallback(async (file: File) => {
    setError('')
    const renderer = getRenderer()
    if (!renderer) return
    try {
      const bitmap = await loadBitmap(file, Math.min(MAX_EDGE, renderer.maxSize))
      fileNameRef.current = baseName(file)
      captureRef.current = await readCaptureDate(file)
      renderer.setImage(bitmap, bitmap.width, bitmap.height)
      setAspect(bitmap.width / bitmap.height)
      setFaces([])
      setEditing(false)
      setTargets([])
      setKept(new Set())
      setOutlines(new Map())
      setSilMode('ask')
      setZoom({ s: 1, tx: 0, ty: 0 })
      historyRef.current = []
      setCanUndo(false)
      setHasImage(true)
      setDetection('detecting')

      const source = document.createElement('canvas')
      source.width = bitmap.width
      source.height = bitmap.height
      source.getContext('2d')!.drawImage(bitmap, 0, 0)
      sourceRef.current = source
      setPhotoSize({ w: source.width, h: source.height })

      const found = await detectFaces(bitmap, bitmap.width, bitmap.height)
      const people = await detectPeople(bitmap, bitmap.width, bitmap.height, 'iou', 'large', Math.max(bitmap.width, bitmap.height) >= 2000 ? [2, 3] : [2])
      peopleRef.current = people
      bitmap.close()
      outlineLog.length = 0
      outlineLog.push(`found: ${found?.length ?? 0} faces, ${people.length} people`)
      const detected: DetectedFace[] = found ?? []
      const everyone = buildTargets(people, detected, source.width, source.height)
      setTargets(everyone)
      const subject = mainSubject(everyone)
      setKept(new Set(subject === null ? [] : [subject]))
      outlineLog.push(`main subject: ${subject === null ? 'none' : `#${subject}`}`)
      if (found === null) {
        setDetection('off')
      } else {
        setFaces(found.map((f) => ({ ...f, id: newFaceId(), source: 'auto' })))
        setDetection('done')
      }
    } catch (e) {
      console.error(e)
      setError('這個檔案打不開，請換一張 JPG 或 PNG 照片試試')
    }
  }, [getRenderer])
  // The intro's 「用範例照片試試」 hands a sample photo in; open it like a picked file.
  useEffect(() => {
    if (sample) openFile(sample.file)
  }, [sample, openFile])

  const pickFilter = (id: string) => {
    const next = FILTERS.find((f) => f.id === id)!
    setFilterId(id)
    setStrength(next.defaultStrength)
  }

  const save = async () => {
    const renderer = rendererRef.current
    if (!renderer) return
    setSaving(true)
    try {
      renderer.render(resolveParams(filter), strength / 100)
      const out = maskCanvasRef.current
      let raw: Blob
      if (masking && out) {
        const ctx = out.getContext('2d')!
        ctx.drawImage(renderer.canvas, 0, 0)
        applyMask(ctx, maskStyle, targets, kept, outlines)
        raw = await new Promise<Blob>((ok, fail) => out.toBlob((b) => (b ? ok(b) : fail(new Error('匯出失敗'))), 'image/jpeg', 0.95))
      } else {
        raw = await renderer.toBlob()
      }
      const blob = await withCaptureDate(raw, captureRef.current)
      const name = `${fileNameRef.current}_${filter.id}${masking ? `_${maskStyle}` : ''}.jpg`
      showDone(await deliverFiles([new File([blob], name, { type: 'image/jpeg' })]))
    } finally {
      setSaving(false)
    }
  }

  // Faces marked by hand become people to mask too. Rebuilding renumbers
  // everyone, so carry over who was kept and the outlines already worked out.
  const changeFaces = (next: Face[]) => {
    setFaces(next)
    const source = sourceRef.current
    if (!source) return
    const rebuilt = buildTargets(peopleRef.current, next, source.width, source.height)
    const same = (a: MaskTarget, b: MaskTarget) =>
      a.body.x === b.body.x && a.body.y === b.body.y && a.body.width === b.body.width && a.face.x === b.face.x && a.face.y === b.face.y
    const nextKept = new Set<number>()
    const nextOutlines = new Map<number, Outline>()
    for (const t of rebuilt) {
      const old = targets.find((o) => same(o, t))
      if (!old) continue
      if (kept.has(old.id)) nextKept.add(t.id)
      const outline = outlines.get(old.id)
      if (outline) nextOutlines.set(t.id, outline)
    }
    setTargets(rebuilt)
    setKept(nextKept)
    setOutlines(nextOutlines)
  }

  const union = (a: FaceBox, b: FaceBox): FaceBox => {
    const x = Math.min(a.x, b.x)
    const y = Math.min(a.y, b.y)
    return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y }
  }

  const snapshot = () => {
    historyRef.current.push({ targets, kept, outlines })
    if (historyRef.current.length > 30) historyRef.current.shift()
    setCanUndo(true)
  }

  const undo = () => {
    const last = historyRef.current.pop()
    setCanUndo(historyRef.current.length > 0)
    if (!last) return
    outlinesRef.current = last.outlines
    setOutlines(last.outlines)
    setKept(last.kept)
    setTargets(last.targets)
    outlineLog.push('undo')
  }

  const removeTarget = (t: MaskTarget) => {
    snapshot()
    const nextKept = new Set(kept)
    nextKept.delete(t.id)
    const nextOutlines = new Map(outlines)
    nextOutlines.delete(t.id)
    outlinesRef.current = nextOutlines
    setKept(nextKept)
    setOutlines(nextOutlines)
    setTargets(targets.filter((o) => o.id !== t.id))
    outlineLog.push(`tap → #${t.id} removed`)
  }

  // A loop drawn around someone or something: outline what is inside, kept
  // inside the loop. Anyone already found inside the loop is redone.
  const addFromLoop = async (loop: { x: number; y: number }[]) => {
    const xs = loop.map((p) => p.x)
    const ys = loop.map((p) => p.y)
    const x = Math.min(...xs)
    const y = Math.min(...ys)
    const body = { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
    if (body.width < 0.01 || body.height < 0.01) return
    snapshot()
    const inLoop = (t: MaskTarget) => pointInLoop(loop, t.body.x + t.body.width / 2, t.body.y + t.body.height / 2)
    const redo = targets.filter(inLoop)
    const rest = targets.filter((t) => !inLoop(t))
    const id = Math.max(0, ...targets.map((t) => t.id)) + 1
    const face = { x: body.x + body.width * 0.35, y: body.y, width: body.width * 0.3, height: body.height * 0.12 }
    const nextOutlines = new Map(outlines)
    const nextKept = new Set(kept)
    for (const t of redo) {
      nextOutlines.delete(t.id)
      nextKept.delete(t.id)
    }
    outlinesRef.current = nextOutlines
    setOutlines(nextOutlines)
    setKept(nextKept)
    setTargets([...rest, { id, body, face, guessed: true, lasso: loop, color: PASTELS[(id - 1) % PASTELS.length] }])
    outlineLog.push(`circle → #${id} added${redo.length ? `, replacing ${redo.map((t) => `#${t.id}`).join(' ')}` : ''}`)
  }

  const cyclePerson = (t: MaskTarget) => {
    if (!kept.has(t.id)) {
      snapshot()
      setKept(new Set(kept).add(t.id))
      outlineLog.push(`tap → #${t.id} kept`)
      return
    }
    removeTarget(t)
  }


  const addPersonAt = async (x: number, y: number) => {
    const source = sourceRef.current
    if (!source) return
    setAdding(true)
    try {
      const found = await findPersonAt(source, x, y)
      if (!found) {
        setAddMiss(true)
        return
      }
      setAddMiss(false)
      snapshot()
      const inside = (b: FaceBox) => x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height
      // Tapped on someone the people model found: their whole box, so a tap
      // on a shirt still covers the whole person.
      const person = peopleRef.current.filter(inside).sort((a, b) => a.width * a.height - b.width * b.height)[0]
      const rough = person ? union(found, person) : found
      // A little room around the rough box; the close crop then outlines properly.
      const pad = 0.06
      const bx = Math.max(0, rough.x - rough.width * pad)
      const by = Math.max(0, rough.y - rough.height * pad)
      let body = {
        x: bx,
        y: by,
        width: Math.min(1, rough.x + rough.width * (1 + pad)) - bx,
        height: Math.min(1, rough.y + rough.height * (1 + pad)) - by,
      }
      // Tapped on a part of someone already there (legs below a coloured
      // torso): grow that person instead of starting a new colour.
      const same = targets.find((t) => {
        const o = outlines.get(t.id)
        return o && overlapRatio(t.body, body) > 0.5 && maskCovers(o, x, y, 0.04)
      })
      if (same) {
        body = union(same.body, body)
        const grown = { ...same, body, taps: [...(same.taps ?? []), { x, y }] }
        const nextOutlines = new Map(outlines)
        nextOutlines.delete(same.id)
        outlinesRef.current = nextOutlines
        setOutlines(nextOutlines)
        setTargets(targets.map((t) => (t.id === same.id ? grown : t)))
        outlineLog.push(`tap → #${same.id} extended`)
        return
      }
      const id = Math.max(0, ...targets.map((t) => t.id)) + 1
      const face = { x: body.x + body.width * 0.35, y: body.y, width: body.width * 0.3, height: body.height * 0.12 }
      setTargets([...targets, { id, body, face, guessed: true, taps: [{ x, y }], color: PASTELS[(id - 1) % PASTELS.length] }])
      outlineLog.push(`tap → #${id} added`)
    } finally {
      setAdding(false)
    }
  }

  // Short tap on the photo: switch the person there between hidden and kept.
  // Long press: show the original, as before.
  // Pinch tracking runs in the capture phase, before the photo's own tap and
  // circle handling, so a second finger turns whatever started into a pinch.
  const viewportPoint = (e: React.PointerEvent) => {
    const r = viewportRef.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const pinchState = () => {
    const [a, b] = [...pointersRef.current.values()]
    return { d: Math.hypot(a.x - b.x, a.y - b.y), m: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }
  }
  const pinchDown = (e: React.PointerEvent) => {
    pointersRef.current.set(e.pointerId, viewportPoint(e))
    if (pointersRef.current.size === 2) {
      // Cancel the tap, hold or loop the first finger started.
      if (pressRef.current) clearTimeout(pressRef.current.timer)
      pressRef.current = null
      lassoRef.current = null
      setLassoPath(null)
      setComparing(false)
      const { d, m } = pinchState()
      pinchRef.current = { d0: Math.max(1, d), m0: m, s0: zoom.s, tx0: zoom.tx, ty0: zoom.ty }
    }
  }
  const pinchMove = (e: React.PointerEvent) => {
    if (!pointersRef.current.has(e.pointerId)) return
    pointersRef.current.set(e.pointerId, viewportPoint(e))
    const p = pinchRef.current
    const vp = viewportRef.current
    if (!p || !vp || pointersRef.current.size !== 2) return
    const { d, m } = pinchState()
    // Up to where one photo pixel covers about two screen pixels; past that
    // there is no more detail to see, only bigger blur.
    const native = (canvasRef.current?.width ?? vp.clientWidth) / (vp.clientWidth * (window.devicePixelRatio || 1))
    const s = Math.min(Math.max(2, native * 2), Math.max(1, (p.s0 * d) / p.d0))
    // Keep the photo point that was under the fingers under them.
    const ux = (p.m0.x - p.tx0) / p.s0
    const uy = (p.m0.y - p.ty0) / p.s0
    const W = vp.clientWidth
    const H = vp.clientHeight
    const tx = Math.min(0, Math.max(W - W * s, m.x - ux * s))
    const ty = Math.min(0, Math.max(H - H * s, m.y - uy * s))
    setZoom({ s, tx, ty })
  }
  const pinchUp = (e: React.PointerEvent) => {
    pointersRef.current.delete(e.pointerId)
    // Stay in pinch until every finger is up, so lifting one is not a tap.
    if (pointersRef.current.size === 0) window.setTimeout(() => (pinchRef.current = null), 0)
  }

  const pointAt = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) }
  }

  const lassoMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const path = lassoRef.current
    // Holding to see the original: the finger is meant to stay put.
    if (!path || pinchRef.current || comparing) return
    // A circle starts only once the finger has travelled as far as a tap may
    // wobble (12 px); before that, a press is still a tap or a hold, and a
    // shaky hold must not turn into a circle and cancel the comparison.
    const press = pressRef.current
    if (path.length === 1 && press) {
      if (Math.hypot(e.clientX - press.px, e.clientY - press.py) < 12) return
      clearTimeout(press.timer)
      pressRef.current = null
    }
    const p = pointAt(e)
    const last = path[path.length - 1]
    if (Math.hypot(p.x - last.x, p.y - last.y) < 0.004 / zoom.s) return
    path.push(p)
    setLassoPath([...path])
  }


  const lassoEnd = () => {
    const path = lassoRef.current
    lassoRef.current = null
    setLassoPath(null)
    if (!path) return
    if (path.length >= 6) void addFromLoop(path)
  }

  const pressStart = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (editing || pinchRef.current || pointersRef.current.size > 1) return
    // Silhouettes: every press may become a circle; it only counts as one
    // once the finger has travelled (see lassoMove). A short tap stays a tap.
    if (maskStyle === 'silhouette' && silMode !== 'ask' && !outlining && !adding) {
      e.currentTarget.setPointerCapture(e.pointerId)
      lassoRef.current = [pointAt(e)]
    }
    const r = e.currentTarget.getBoundingClientRect()
    const x = (e.clientX - r.left) / r.width
    const y = (e.clientY - r.top) / r.height
    const timer = window.setTimeout(() => {
      pressRef.current = null
      setComparing(true)
    }, HOLD_MS)
    pressRef.current = { timer, x, y, px: e.clientX, py: e.clientY }
  }

  // Only a real tap switches a person: lifting the finger where it went down.
  // Scrolling the page past the photo cancels the press and must not count.
  const pressEnd = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (pinchRef.current) return
    if (lassoRef.current && lassoRef.current.length >= 6) {
      if (e.type !== 'pointerleave') lassoEnd()
      setComparing(false)
      return
    }
    lassoRef.current = null
    setLassoPath(null)
    const press = pressRef.current
    pressRef.current = null
    if (press) {
      clearTimeout(press.timer)
      const tap = e.type === 'pointerup' && Math.hypot(e.clientX - press.px, e.clientY - press.py) < 12
      if (tap && maskStyle === 'silhouette' && silMode !== 'ask') {
        // Silhouettes: tap a person to go hidden → kept (shown veiled) →
        // removed; tap anyone not outlined yet to add them.
        if (!outlining && !adding) {
          const hit = outlineAt(targets, outlines, press.x, press.y)
          if (hit) cyclePerson(hit)
          else void addPersonAt(press.x, press.y)
        }
      } else if (masking && tap) {
        const hit = targetAt(targets, press.x, press.y, maskStyle === 'silhouette' ? outlines : undefined)
        if (hit) {
          const next = new Set(kept)
          if (next.has(hit.id)) next.delete(hit.id)
          else next.add(hit.id)
          outlineLog.push(`tap → #${hit.id} ${next.has(hit.id) ? 'kept' : 'hidden'}`)
          setKept(next)
        }
      }
    }
    setComparing(false)
  }

  const startBatch = async (list: FileList) => {
    const picked = Array.from(list)
    const inputs = picked.slice(0, BATCH_LIMIT)
    const params = resolveParams(filter)
    setBatch({ total: inputs.length, done: 0, skipped: picked.length - inputs.length, look: `${filter.name} ${strength}%` })
    try {
      const result = await runBatch(inputs, params, strength / 100, filter.id, (done) =>
        setBatch((b) => b && { ...b, done }),
      )
      setBatch((b) => b && { ...b, result })
    } catch (e) {
      console.error(e)
      setBatch(null)
      setError('批次處理失敗，請少選幾張再試一次')
    }
  }

  return (
    <>
      <section className="stage">
        {hasImage && (
          <label className="stage-action">
            換一張
            <input type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && openFile(e.target.files[0])} />
          </label>
        )}
        <div
          ref={viewportRef}
          className={hasImage ? 'zoom-viewport' : 'zoom-viewport hidden'}
          onPointerDownCapture={pinchDown}
          onPointerMoveCapture={pinchMove}
          onPointerUpCapture={pinchUp}
          onPointerCancelCapture={pinchUp}
        >
        <div
          className="canvas-wrap"
          style={zoom.s > 1 ? { transform: `translate(${zoom.tx}px, ${zoom.ty}px) scale(${zoom.s})`, transformOrigin: '0 0' } : undefined}
        >
          <canvas
            ref={canvasRef}
            className="photo"
            onPointerDown={pressStart}
            onPointerMove={lassoMove}
            onPointerUp={pressEnd}
            onPointerLeave={pressEnd}
            onPointerCancel={pressEnd}
            onContextMenu={(e) => e.preventDefault()}
          />
          <canvas ref={maskCanvasRef} className={masking && !comparing && !editing ? 'photo mask-layer' : 'photo mask-layer hidden'} aria-hidden="true" />
          {DEBUG && maskStyle !== 'none' && (
            // ?debug=1: each person's box (red, numbered) and seen face (green),
            // drawn as thin lines that stay thin when zoomed in.
            <svg className="mask-layer" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
              {targets.map((t) => (
                <g key={t.id}>
                  <rect x={t.body.x} y={t.body.y} width={t.body.width} height={t.body.height} className="debug-box" />
                  {!t.guessed && <rect x={t.face.x} y={t.face.y} width={t.face.width} height={t.face.height} className="debug-face" />}
                </g>
              ))}
            </svg>
          )}
          {DEBUG &&
            maskStyle !== 'none' &&
            targets.map((t) => (
              <span
                key={t.id}
                className="debug-label"
                style={{ left: `${t.body.x * 100}%`, top: `${t.body.y * 100}%`, transform: `scale(${1 / zoom.s})` }}
              >
                #{t.id}
              </span>
            ))}
          {lassoPath && (
            <svg className="mask-layer" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
              <polygon points={lassoPath.map((p) => `${p.x},${p.y}`).join(' ')} className="lasso" />
            </svg>
          )}
          {editing && <FaceEditor faces={faces} aspect={aspect} onChange={changeFaces} />}
        </div>
        </div>
        {hasImage && zoom.s > 1 && (
          <button className="stage-action zoom-reset" onClick={() => setZoom({ s: 1, tx: 0, ty: 0 })}>
            {Math.round(zoom.s * 10) / 10}× · 還原
          </button>
        )}
        {!hasImage && (
          <label
            className="drop"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault()
              const f = e.dataTransfer.files[0]
              if (f) openFile(f)
            }}
          >
            <span className="drop-main">
              <span className="big">選一張照片</span>
              <span className="muted">暗的、逆光的照片效果最明顯</span>
            </span>
            <input type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && openFile(e.target.files[0])} />
          </label>
        )}
        {comparing && <span className="badge">原圖</span>}
      </section>

      {error && <p className="error">{error}</p>}

      {hasImage && (
        <>
          <div className="status-row">
            <p className="status">
              {editing ? (
                <span>點一下加臉，拖曳調整</span>
              ) : (
                <>
                  {detection === 'detecting' && '正在偵測…'}
                  {detection !== 'detecting' && faces.length === 0 && (maskStyle === 'none' ? '未偵測到人臉 · 整張補光' : '未偵測到人臉')}
                  {detection !== 'detecting' && faces.length > 0 && `偵測到 ${faces.length} 個人`}
                  <span className="muted"> · 按住照片看原圖</span>
                </>
              )}
            </p>
            <button
              className={editing ? 'mark on' : 'mark'}
              disabled={detection === 'detecting'}
              onClick={() => setEditing(!editing)}
            >
              {editing ? '完成' : '標記臉部'}
            </button>
          </div>

          <div className="section-head">
            <span className="eyebrow">LIGHT · 濾鏡</span>
            <span className="muted small">{filter.description}</span>
          </div>
          <div className="filters" role="radiogroup" aria-label="濾鏡">
            {FILTERS.map((f, i) => (
              <button
                key={f.id}
                role="radio"
                aria-checked={f.id === filter.id}
                className={f.id === filter.id ? 'chip on' : 'chip'}
                onClick={() => pickFilter(f.id)}
              >
                <span className="idx">{String(i + 1).padStart(2, '0')}</span>
                {f.name}
              </button>
            ))}
          </div>

          <label className="slider">
            <span className="eyebrow">強度</span>
            <input type="range" min={0} max={100} value={strength} onChange={(e) => setStrength(+e.target.value)} />
            <span className="num">{strength}</span>
          </label>

          <div className="section-head">
            <span className="eyebrow">MASK · 隱身</span>
            <span className="muted small">{MASK_STYLES.find((m) => m.id === maskStyle)?.description}</span>
          </div>
          <div className="filters" role="radiogroup" aria-label="隱身款式">
            {MASK_STYLES.map((m, i) => (
              <button
                key={m.id}
                role="radio"
                aria-checked={m.id === maskStyle}
                className={m.id === maskStyle ? 'chip on' : 'chip'}
                onClick={() => setMaskStyle(m.id)}
              >
                <span className="idx">{String(i).padStart(2, '0')}</span>
                {m.name}
              </button>
            ))}
          </div>
          {maskStyle === 'silhouette' && hasImage && silMode === 'ask' && detection !== 'detecting' && (
            <div className="sil-choice">
              <SilhouettePreview />
              <div>
                <p className="small">
                  路人換成粉彩色塊，主角保留
                  {targets.length > 0 ? ` · 約 ${estimateSeconds(targets, photoSize.w, photoSize.h)} 秒` : ''}
                </p>
                {samFirstTime && <p className="muted small">第一次需下載約 50 MB，建議連 Wi-Fi</p>}
                <div className="sil-actions">
                  {targets.length > 0 && (
                    <button className="chip on" onClick={() => setSilMode('auto')}>
                      自動描出所有人
                    </button>
                  )}
                  <button
                    className="chip"
                    onClick={() => setSilMode('manual')}
                  >
                    自己圈選
                  </button>
                </div>
              </div>
            </div>
          )}
          {maskStyle === 'silhouette' && hasImage && silMode !== 'ask' && (
            <div className="filters">
              {outlining && silMode === 'auto' && (
                <button
                  className="chip"
                  onClick={() => {
                    // Keep who is already outlined; stop on the rest.
                    setSilMode('manual')
                    outlineLog.push('stopped')
                  }}
                >
                  停止
                </button>
              )}
              {canUndo && !outlining && !adding && (
                <button className="chip" onClick={undo}>
                  復原
                </button>
              )}
            </div>
          )}
          {maskStyle === 'silhouette' && silMode !== 'ask' && showHowTo && (
            <p className="hint small">
              點色塊切換隱身、保留、移除 · 點人加入 · 圈一圈描物件 · 兩指放大
              <button className="link" onClick={dismissHowTo}>
                知道了
              </button>
            </p>
          )}
          {maskStyle !== 'none' && !(maskStyle === 'silhouette' && silMode === 'ask') && (
            <p className="small mask-status">
              {detection === 'detecting'
                ? '正在找人…'
                : targets.length === 0
                  ? maskStyle === 'silhouette'
                    ? adding
                      ? '正在找你點的人…'
                      : `未偵測到人 · 點照片上的人就能加入${addMiss ? ' · 剛剛點的地方沒有偵測到人' : ''}`
                    : '未偵測到人'
                  : maskStyle === 'silhouette' && silMode !== 'ask' && !samReady
                    ? samError
                      ? '模型下載失敗，請確認網路後重選「彩色剪影」'
                      : `下載剪影模型 ${samProgress ? progressText(samProgress) : '準備中'} · 只有第一次需要`
                  : adding
                    ? '正在找你點的人…'
                    : outlining
                      ? `正在描輪廓：第 ${Math.min(targets.length, outlines.size + 1)} / ${targets.length} 人 · 每人約 2–3 秒，第一次要先下載模型`
                      : maskStyle === 'silhouette'
                        ? `${[...outlines.keys()].filter((id) => !kept.has(id)).length} 個隱身 · ${[...outlines.keys()].filter((id) => kept.has(id)).length} 個保留${addMiss ? ' · 剛剛點的地方沒找到人' : ''}`
                        : `${targets.length} 個人：${targets.length - kept.size} 個隱身、${kept.size} 個保留 · 點照片上的人切換`}
            </p>
          )}

          {DEBUG && maskStyle !== 'none' && (
            <pre className="debug">
              {[
                `targets: ${targets.map((t) => `#${t.id}@${Math.round((t.body.x + t.body.width / 2) * 100)}%`).join(' ')}`,
                `kept: ${[...kept].join(', ') || 'none'}`,
                ...outlineLog,
              ].join('\n')}
            </pre>
          )}

          <button className="save" onClick={save} disabled={saving || !!batch || (maskStyle === 'silhouette' && outlining)}>
            {saving ? '處理中…' : '儲存照片'}
          </button>

          {!batch && maskStyle !== 'none' && (
            <p className="muted small batch-note">批次只套濾鏡，不會隱身</p>
          )}
          {!batch && (
            <label className="batch-pick">
              用同樣效果處理多張照片（最多 {BATCH_LIMIT} 張）
              <input
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  if (e.target.files?.length) startBatch(e.target.files)
                  e.target.value = ''
                }}
              />
            </label>
          )}

          {batch && (
            <div className="batch">
              {!batch.result ? (
                <>
                  <p>
                    處理中 {batch.done} / {batch.total}
                  </p>
                  <progress max={batch.total} value={batch.done} />
                </>
              ) : (
                <>
                  <p>
                    完成 {batch.result.files.length} 張，效果：{batch.look}
                  </p>
                  {batch.skipped > 0 && <p className="muted small">一次最多 {BATCH_LIMIT} 張，另外 {batch.skipped} 張沒有處理</p>}
                  {batch.result.failed.length > 0 && (
                    <p className="error small">打不開：{batch.result.failed.join('、')}</p>
                  )}
                  <div className="batch-actions">
                    <button className="save" disabled={!batch.result.files.length} onClick={async () => showDone(await deliverFiles(batch.result!.files))}>
                      儲存 {batch.result.files.length} 張照片
                    </button>
                    <button className="mark" onClick={() => setBatch(null)}>
                      關閉
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </>
      )}

      {toast}

    </>
  )
}
