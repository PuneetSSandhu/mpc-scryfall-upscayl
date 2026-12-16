// Writes the print resolution into a PNG's pHYs chunk. Browsers encode canvas
// PNGs without one, so image editors and print uploaders assume 72 DPI and
// report a 2.74 x 3.74 in card as several feet wide.

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const CRC_TABLE = new Uint32Array(256).map((_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value;
});

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type, payload) {
  const chunk = new Uint8Array(12 + payload.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, payload.length);
  for (let index = 0; index < 4; index += 1) chunk[4 + index] = type.charCodeAt(index);
  chunk.set(payload, 8);
  view.setUint32(8 + payload.length, crc32(chunk.subarray(4, 8 + payload.length)));
  return chunk;
}

export function readPngChunks(bytes) {
  if (!PNG_SIGNATURE.every((value, index) => bytes[index] === value)) {
    throw new Error("The encoded image is not a PNG.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks = [];
  let offset = PNG_SIGNATURE.length;
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const end = offset + 12 + length;
    if (end > bytes.length) throw new Error("The encoded PNG is truncated.");
    chunks.push({ type, start: offset, end, data: bytes.subarray(offset + 8, offset + 8 + length) });
    offset = end;
    if (type === "IEND") break;
  }
  if (chunks[0]?.type !== "IHDR") throw new Error("The encoded PNG has no header.");
  return chunks;
}

export function setPngDpi(bytes, dpi) {
  const chunks = readPngChunks(bytes);
  const pixelsPerMetre = Math.round(dpi / 0.0254);
  const payload = new Uint8Array(9);
  const view = new DataView(payload.buffer);
  view.setUint32(0, pixelsPerMetre);
  view.setUint32(4, pixelsPerMetre);
  payload[8] = 1; // unit: metre
  const physicalChunk = makeChunk("pHYs", payload);

  const kept = chunks.filter(({ type }) => type !== "pHYs");
  const parts = [bytes.subarray(0, PNG_SIGNATURE.length)];
  for (const chunk of kept) {
    parts.push(bytes.subarray(chunk.start, chunk.end));
    if (chunk.type === "IHDR") parts.push(physicalChunk);
  }
  const output = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}
