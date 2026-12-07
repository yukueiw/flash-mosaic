// Phones run out of memory on very large textures; 4096 keeps a 12 MP photo whole.
export const MAX_EDGE = 4096

/** Decodes a photo upright (EXIF rotation applied) and shrinks it to fit `limit`. */
export async function loadBitmap(file: File, limit: number): Promise<ImageBitmap> {
  let bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const scale = Math.min(1, limit / Math.max(bitmap.width, bitmap.height))
  if (scale < 1) {
    const resized = await createImageBitmap(bitmap, {
      resizeWidth: Math.round(bitmap.width * scale),
      resizeHeight: Math.round(bitmap.height * scale),
      resizeQuality: 'high',
    })
    bitmap.close()
    bitmap = resized
  }
  return bitmap
}

export const baseName = (file: File) => file.name.replace(/\.[^.]+$/, '') || 'photo'

/**
 * Hands files to the user. On phones the share sheet is how photos reach the
 * camera roll ("Save Image"); elsewhere they download. Must run inside a tap.
 * Resolves true once the user picked an action, false if they cancelled.
 */
export async function deliverFiles(files: File[]): Promise<boolean> {
  if (navigator.canShare?.({ files })) {
    try {
      await navigator.share({ files })
      return true
    } catch {
      // Cancelled. The browser never says which action was picked, only that one was.
      return false
    }
  }
  for (const file of files) {
    const url = URL.createObjectURL(file)
    const a = document.createElement('a')
    a.href = url
    a.download = file.name
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
    // Browsers drop rapid back-to-back downloads.
    await new Promise((r) => setTimeout(r, 250))
  }
  return true
}
