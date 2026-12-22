import { File } from 'expo-file-system';

/**
 * Reads a photo from the image picker for uploading, without its EXIF data.
 * Android's picker copies that over from the original photo, including the GPS
 * position where it was taken.
 *
 * Not with fetch(): on Android, React Native's can't open file:// addresses.
 */
export async function readPhoto(uri: string): Promise<ArrayBuffer> {
  return withoutExif(await new File(uri).bytes());
}

// A JPEG starts with FF D8. Then come segments (FF, a type, a two-byte length,
// the content) until the one that starts the image itself, type DA. EXIF data is
// in segments of type E1. Other kinds of file don't match and stay as they are.
function withoutExif(file: Uint8Array): ArrayBuffer {
  const result = new Uint8Array(file.length);
  let size = 0;
  const keep = (from: number, to: number) => {
    const part = file.subarray(from, to);
    result.set(part, size);
    size += part.length;
  };

  keep(0, 2);
  let at = 2;
  while (file[at] === 0xff && file[at + 1] !== 0xda) {
    const next = at + 2 + file[at + 2] * 256 + file[at + 3];
    if (file[at + 1] !== 0xe1) keep(at, next);
    at = next;
  }
  keep(at, file.length);
  return result.buffer.slice(0, size);
}
