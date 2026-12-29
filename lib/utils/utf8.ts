export function utf8ByteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

/** Slices a UTF-8 prefix of at most `maxBytes` without splitting multi-byte code points. */
export function sliceUtf8Head(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) return "";
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end -= 1;
  }
  return buf.subarray(0, end).toString("utf8");
}

/** Slices a UTF-8 suffix of at most `maxBytes` without splitting multi-byte code points. */
export function sliceUtf8Tail(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) return "";
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  let start = buf.length - maxBytes;
  while (start < buf.length && (buf[start]! & 0xc0) === 0x80) {
    start += 1;
  }
  return buf.subarray(start).toString("utf8");
}
