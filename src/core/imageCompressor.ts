export interface CompressedImageResult {
  blob: Blob;
  width: number;
  height: number;
  mimeType: string;
}

/**
 * Resizes and compresses a browser image File/Blob to web-friendly WebP (falling back to JPEG)
 * so only lightweight (~150-200 KB) trip photos are uploaded to Cloudflare R2.
 * Always extract EXIF before calling this, because canvas re-encoding strips EXIF.
 */
export async function compressPhotoForUpload(
  source: Blob,
  maxDimension = 1600,
  quality = 0.82,
): Promise<CompressedImageResult> {
  const bitmap = await createImageBitmap(source);
  try {
    const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize 2D canvas context');
    }
    ctx.drawImage(bitmap, 0, 0, width, height);

    const webpBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/webp', quality),
    );
    if (webpBlob && webpBlob.type === 'image/webp') {
      return { blob: webpBlob, width, height, mimeType: 'image/webp' };
    }

    const jpegBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', quality),
    );
    if (!jpegBlob) {
      throw new Error('Image compression failed');
    }
    return { blob: jpegBlob, width, height, mimeType: 'image/jpeg' };
  } finally {
    bitmap.close();
  }
}
