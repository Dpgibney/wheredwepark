import { File } from 'expo-file-system';

/**
 * Reads a photo from the image picker for uploading, without the data stored
 * alongside the picture (EXIF and the like). Android's picker copies that over
 * from the original photo, including the GPS position where it was taken.
 *
 * Not with fetch(): on Android, React Native's can't open file:// addresses.
 */
export async function readPhoto(uri: string): Promise<ArrayBuffer> {
  return join(pictureParts(await new File(uri).bytes()));
}

// The picker gives a JPEG or a PNG. On iPhone it can also be a GIF, which can't
// hold EXIF data. Anything else might, so it's refused rather than uploaded.
function pictureParts(file: Uint8Array): Uint8Array[] {
  const startsWith = (...bytes: number[]) => bytes.every((byte, i) => file[i] === byte);
  if (startsWith(0xff, 0xd8)) return jpegParts(file);
  if (startsWith(0x89, 0x50, 0x4e, 0x47)) return pngParts(file);
  if (startsWith(0x47, 0x49, 0x46)) return [file];
  throw new Error('Unsupported image format');
}

// A JPEG is FF D8, then segments (FF, a type, a two-byte length, the content) up
// to type DA, where the picture itself starts. Types from E0 on hold extra data.
// Only E0, E2 and EE of those matter for showing it: they describe its colors.
function jpegParts(file: Uint8Array): Uint8Array[] {
  const parts = [file.subarray(0, 2)];
  let at = 2;
  while (file[at] === 0xff && file[at + 1] !== 0xda) {
    const type = file[at + 1];
    const next = at + 2 + file[at + 2] * 256 + file[at + 3];
    if (type < 0xe0 || type === 0xe0 || type === 0xe2 || type === 0xee) {
      parts.push(file.subarray(at, next));
    }
    at = next;
  }
  if (file[at] !== 0xff) throw new Error('Damaged JPEG');
  parts.push(file.subarray(at));
  return parts;
}

// A PNG is 8 fixed bytes, then chunks: a four-byte length, a type, the content
// and a four-byte checksum. These types are the picture and its colors.
const PNG_PICTURE_CHUNKS = [
  'IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND', 'sRGB', 'iCCP', 'gAMA', 'cHRM', 'cICP', 'sBIT',
];

function pngParts(file: Uint8Array): Uint8Array[] {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const parts = [file.subarray(0, 8)];
  let at = 8;
  while (at < file.length) {
    const next = at + 12 + view.getUint32(at);
    const type = String.fromCharCode(...file.subarray(at + 4, at + 8));
    if (PNG_PICTURE_CHUNKS.includes(type)) parts.push(file.subarray(at, next));
    at = next;
  }
  return parts;
}

function join(parts: Uint8Array[]): ArrayBuffer {
  const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  for (const part of parts) {
    result.set(part, at);
    at += part.length;
  }
  return result.buffer;
}
