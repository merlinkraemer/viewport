const SEND_AS_IS_BYTES = 1_500_000;
const SEND_AS_IS_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const MAX_SIDE = 2000;
const JPEG_QUALITY = 0.85;
export const MAX_COMMENT_IMAGES = 4;
const IMAGES_ENDPOINT = '__viewport/';

function readDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('could not read image'));
    reader.readAsDataURL(blob);
  });
}

async function shrink(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
}

export function prepareImage(file) {
  if (file.size <= SEND_AS_IS_BYTES && SEND_AS_IS_TYPES.has(file.type)) return readDataUrl(file);
  return shrink(file);
}

export function clipboardImages(clipboard) {
  if (!clipboard) return [];
  const fromItems = [...clipboard.items].filter((item) => item.kind === 'file' && item.type.startsWith('image/')).map((item) => item.getAsFile()).filter(Boolean);
  return fromItems.length ? fromItems : [...clipboard.files].filter((file) => file.type.startsWith('image/'));
}

export function commentImageUrl(image) {
  return image.startsWith('data:') ? image : `${IMAGES_ENDPOINT}${image}`;
}
