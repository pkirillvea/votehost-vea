export interface ImagePreset {
  maxWidth: number
  maxHeight: number
  quality: number
  /**
   * When a PNG source is kept as PNG instead of being re-encoded as JPEG
   * (JPEG has no alpha channel, so transparent areas would turn black).
   * "always": any PNG source. "if-transparent": only PNGs that use transparency.
   * Non-PNG sources are always encoded as JPEG.
   */
  keepPng: "always" | "if-transparent"
}

export const avatarPreset: ImagePreset = { maxWidth: 256, maxHeight: 256, quality: 0.82, keepPng: "if-transparent" }
export const logoPreset: ImagePreset = { maxWidth: 1120, maxHeight: 373, quality: 0.85, keepPng: "if-transparent" }
// Brand logo (System Settings → Branding, election override): square-ish, 512px max on the long side.
export const brandPreset: ImagePreset = { maxWidth: 512, maxHeight: 512, quality: 0.9, keepPng: "always" }

function hasTransparency(canvas: HTMLCanvasElement): boolean {
  const data = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 255) return true
  }
  return false
}

function encodeCanvas(canvas: HTMLCanvasElement, sourceType: string, preset: ImagePreset): Promise<Blob> {
  const asPng =
    sourceType === "image/png" &&
    (preset.keepPng === "always" || hasTransparency(canvas))
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Canvas toBlob failed"))),
      asPng ? "image/png" : "image/jpeg",
      asPng ? undefined : preset.quality
    )
  )
}

/** Upload filename with the extension matching the encoded blob (.png or .jpg). */
export function uploadFilename(originalName: string, blob: Blob): string {
  return originalName.replace(/\.[^.]+$/, "") + (blob.type === "image/png" ? ".png" : ".jpg")
}

export async function cropToSquare(
  file: File,
  area: { x: number; y: number; width: number; height: number },
  outputSize = 256,
  preset: ImagePreset = avatarPreset
): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" })
  const canvas = document.createElement("canvas")
  canvas.width = outputSize
  canvas.height = outputSize
  canvas.getContext("2d")!.drawImage(bitmap, area.x, area.y, area.width, area.height, 0, 0, outputSize, outputSize)
  bitmap.close()
  return encodeCanvas(canvas, file.type, preset)
}

export async function resizeForUpload(file: File, preset: ImagePreset): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" })

  const scaleW = preset.maxWidth / bitmap.width
  const scaleH = preset.maxHeight / bitmap.height
  const scale = Math.min(1, scaleW, scaleH)

  const w = Math.round(bitmap.width * scale)
  const h = Math.round(bitmap.height * scale)

  const canvas = document.createElement("canvas")
  canvas.width = w
  canvas.height = h
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, w, h)
  bitmap.close()

  return encodeCanvas(canvas, file.type, preset)
}
