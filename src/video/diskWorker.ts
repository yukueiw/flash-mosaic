/// <reference lib="webworker" />
// Writes the exported video into the browser's private storage (OPFS) as it is
// encoded, so a long video never has to fit in memory. Sync access handles,
// the fast and widely supported way to write OPFS files, only exist in workers.

type Request =
  | { id: number; op: 'open'; dir: string; name: string }
  | { id: number; op: 'write'; data: ArrayBuffer; position: number }
  | { id: number; op: 'close' }

let handle: FileSystemSyncAccessHandle | null = null

self.onmessage = async (e: MessageEvent<Request>) => {
  const msg = e.data
  try {
    if (msg.op === 'open') {
      const root = await navigator.storage.getDirectory()
      const dir = await root.getDirectoryHandle(msg.dir, { create: true })
      const file = await dir.getFileHandle(msg.name, { create: true })
      handle = await file.createSyncAccessHandle()
      handle.truncate(0)
    } else if (msg.op === 'write') {
      handle!.write(new Uint8Array(msg.data), { at: msg.position })
    } else if (msg.op === 'close') {
      handle?.flush()
      handle?.close()
      handle = null
    }
    self.postMessage({ id: msg.id, ok: true })
  } catch (err) {
    const quota = err instanceof DOMException && err.name === 'QuotaExceededError'
    self.postMessage({ id: msg.id, ok: false, error: String(err), quota })
  }
}
