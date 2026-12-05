// Keep multipart requests below the hosted request size limit.
export const maxPropertyPhotoUploadBytes = 4 * 1024 * 1024;

const minimumJpegBytes = 1024 * 1024;
const maxLongEdge = 2400;
const jpegQuality = 0.88;

export async function optimizePropertyPhoto(file: File): Promise<File> {
  if (file.type !== "image/jpeg" || file.size <= minimumJpegBytes) return file;

  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const canvas = document.createElement("canvas");
    try {
      const scale = Math.min(1, maxLongEdge / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) return file;
      context.imageSmoothingQuality = "high";
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    } finally {
      bitmap.close();
    }

    const encoded = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", jpegQuality));
    if (encoded?.type !== "image/jpeg" || encoded.size === 0 || encoded.size > maxPropertyPhotoUploadBytes) return file;

    const needsCompressionToUpload = file.size > maxPropertyPhotoUploadBytes;
    if (!needsCompressionToUpload && encoded.size >= file.size * 0.8) return file;

    return new File([encoded], file.name, { type: encoded.type, lastModified: file.lastModified });
  } catch {
    return file;
  }
}
