import type { StreamTargetChunk } from 'mediabunny'

// Exports are written here, in the site's private storage on this device. They
// never leave the device; old ones are cleared before each new export.
const DIR = 'exports'

export class DiskFullError extends Error {}

type Reply = { id: number; ok: boolean; error?: string; quota?: boolean }

/** A file in private storage that the encoder writes into piece by piece. */
export class DiskOutput {
  private worker: Worker
  private nextId = 1
  private pending = new Map<number, (r: Reply) => void>()

  readonly name: string

  private constructor(name: string) {
    this.name = name
    this.worker = new Worker(new URL('./diskWorker.ts', import.meta.url), { type: 'module' })
    this.worker.onmessage = (e: MessageEvent<Reply>) => {
      this.pending.get(e.data.id)?.(e.data)
      this.pending.delete(e.data.id)
    }
  }

  private send(msg: object, transfer: Transferable[] = []): Promise<void> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, (r) => {
        if (r.ok) resolve()
        else reject(r.quota ? new DiskFullError(r.error) : new Error(r.error))
      })
      this.worker.postMessage({ id, ...msg }, transfer)
    })
  }

  /** Opens a fresh output file, or returns null where private storage is not available. */
  static async create(name: string): Promise<DiskOutput | null> {
    if (!navigator.storage?.getDirectory || typeof Worker === 'undefined') return null
    await clearExports()
    const out = new DiskOutput(name)
    try {
      await out.send({ op: 'open', dir: DIR, name })
      return out
    } catch (err) {
      console.warn('Private storage unavailable, keeping the export in memory:', err)
      out.worker.terminate()
      return null
    }
  }

  /** The stream the encoder writes into; each write waits for the disk. */
  get writable(): WritableStream<StreamTargetChunk> {
    return new WritableStream<StreamTargetChunk>({
      write: (chunk) => {
        // Copy, since the encoder may reuse its buffer after this returns.
        const data = chunk.data.slice().buffer
        return this.send({ op: 'write', data, position: chunk.position }, [data])
      },
    })
  }

  /** Finishes writing and returns the file, read straight from storage. */
  async finish(type: string): Promise<File> {
    await this.send({ op: 'close' })
    this.worker.terminate()
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIR)
    const file = await (await dir.getFileHandle(this.name)).getFile()
    return new File([file], this.name, { type })
  }

  abort() {
    void this.send({ op: 'close' }).finally(() => this.worker.terminate())
  }
}

/** Removes earlier exports so they do not pile up on the device. */
export async function clearExports() {
  try {
    const root = await navigator.storage.getDirectory()
    await root.removeEntry(DIR, { recursive: true })
  } catch {
    // Nothing to clear.
  }
}

let probe: Promise<boolean> | null = null

/** Whether long exports can stream to private storage on this browser. */
export function canWriteToDisk(): Promise<boolean> {
  probe ??= (async () => {
    const out = await DiskOutput.create('probe.bin')
    if (!out) return false
    await out.finish('application/octet-stream').catch(() => null)
    await clearExports()
    return true
  })()
  return probe
}
