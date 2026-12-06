/**
 * Save blobs as files. Many PNGs download one after another (no zip
 * dependency); browsers may ask once to allow multiple downloads.
 */

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.rel = 'noopener'
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Revoke later: some browsers start the download asynchronously.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export function downloadText(textContent: string, filename: string, type = 'application/json'): void {
  downloadBlob(new Blob([textContent], { type }), filename)
}

/** Download several files in sequence, `delayMs` apart. */
export async function downloadAll(files: { filename: string; blob: Blob }[], delayMs = 400): Promise<void> {
  for (let i = 0; i < files.length; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, delayMs))
    downloadBlob(files[i].blob, files[i].filename)
  }
}
