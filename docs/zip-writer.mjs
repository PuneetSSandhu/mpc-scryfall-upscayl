// Packs files into a ZIP archive in the browser, with no library.
// Entries are stored uncompressed: PNGs are already deflate-compressed, so
// compressing them again would take time and save almost nothing. The
// archive is a Blob that references each file's Blob rather than copying it,
// so packing a large deck needs little extra memory. Archives past 4 GB
// (a deck at 1200 DPI can reach that) are written as ZIP64.

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const ZIP64_END_OF_CENTRAL_DIRECTORY = 0x06064b50;
const ZIP64_END_LOCATOR = 0x07064b50;
const ZIP64_EXTRA_FIELD = 0x0001;
const UTF8_NAMES = 0x0800;
const VERSION_DEFAULT = 20;
const VERSION_ZIP64 = 45;
const MAX_32 = 0xffffffff;
const MAX_16 = 0xffff;

// Slicing-by-8 CRC-32 tables: about eight times faster than one table, which
// matters when checksumming hundreds of megabytes on the page's main thread.
const CRC_TABLES = (() => {
  const tables = Array.from({ length: 8 }, () => new Uint32Array(256));
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    tables[0][index] = value;
  }
  for (let index = 0; index < 256; index += 1) {
    let value = tables[0][index];
    for (let table = 1; table < 8; table += 1) {
      value = tables[0][value & 0xff] ^ (value >>> 8);
      tables[table][index] = value;
    }
  }
  return tables;
})();

// CRC-32 of `bytes`; pass the previous result as `crc` to continue a running
// checksum across chunks.
export function crc32(bytes, crc = 0) {
  const [t0, t1, t2, t3, t4, t5, t6, t7] = CRC_TABLES;
  let value = ~crc;
  let index = 0;
  for (const end = bytes.length - 7; index < end; index += 8) {
    const low =
      (bytes[index] | (bytes[index + 1] << 8) | (bytes[index + 2] << 16) | (bytes[index + 3] << 24)) ^
      value;
    value =
      t7[low & 0xff] ^
      t6[(low >>> 8) & 0xff] ^
      t5[(low >>> 16) & 0xff] ^
      t4[low >>> 24] ^
      t3[bytes[index + 4]] ^
      t2[bytes[index + 5]] ^
      t1[bytes[index + 6]] ^
      t0[bytes[index + 7]];
  }
  for (; index < bytes.length; index += 1) {
    value = t0[(value ^ bytes[index]) & 0xff] ^ (value >>> 8);
  }
  return ~value >>> 0;
}

// Prepared images never change once made, so a checksum is computed once per
// Blob and reused when the same image is downloaded again.
const crcCache = new WeakMap();

async function blobCrc32(blob, onBytes) {
  const cached = crcCache.get(blob);
  if (cached !== undefined) {
    onBytes(blob.size);
    return cached;
  }
  let crc = 0;
  if (typeof blob.stream === "function") {
    // Reading in chunks keeps memory flat and lets the page repaint between them.
    const reader = blob.stream().getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      crc = crc32(value, crc);
      onBytes(value.length);
    }
  } else {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    crc = crc32(bytes);
    onBytes(bytes.length);
  }
  crcCache.set(blob, crc);
  return crc;
}

// MS-DOS date and time fields, in local time as unzip tools expect.
export function dosDateTime(date) {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

// Archive names must be unique; desktop file systems ignore case.
export function uniqueEntryNames(names) {
  const used = new Set();
  return names.map((name) => {
    let candidate = name;
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot) : "";
    for (let copy = 2; used.has(candidate.toLocaleLowerCase()); copy += 1) {
      candidate = `${stem} (${copy})${extension}`;
    }
    used.add(candidate.toLocaleLowerCase());
    return candidate;
  });
}

function toBlob(data) {
  return data instanceof Blob ? data : new Blob([data]);
}

function localHeader(entry, stamp) {
  const header = new Uint8Array(30 + entry.name.length);
  const view = new DataView(header.buffer);
  view.setUint32(0, LOCAL_HEADER, true);
  view.setUint16(4, VERSION_DEFAULT, true);
  view.setUint16(6, UTF8_NAMES, true);
  view.setUint16(8, 0, true); // stored
  view.setUint16(10, stamp.time, true);
  view.setUint16(12, stamp.date, true);
  view.setUint32(14, entry.crc, true);
  view.setUint32(18, entry.size, true);
  view.setUint32(22, entry.size, true);
  view.setUint16(26, entry.name.length, true);
  view.setUint16(28, 0, true);
  header.set(entry.name, 30);
  return header;
}

// Only a header's offset can pass 4 GB (no single image comes near it), so
// the ZIP64 extra field carries just that offset.
function centralHeader(entry, stamp, forceZip64) {
  const zip64 = forceZip64 || entry.offset >= MAX_32;
  const extraLength = zip64 ? 12 : 0;
  const header = new Uint8Array(46 + entry.name.length + extraLength);
  const view = new DataView(header.buffer);
  const version = zip64 ? VERSION_ZIP64 : VERSION_DEFAULT;
  view.setUint32(0, CENTRAL_HEADER, true);
  // "Made by" MS-DOS, so unzip tools give the files ordinary permissions.
  view.setUint16(4, version, true);
  view.setUint16(6, version, true);
  view.setUint16(8, UTF8_NAMES, true);
  view.setUint16(10, 0, true);
  view.setUint16(12, stamp.time, true);
  view.setUint16(14, stamp.date, true);
  view.setUint32(16, entry.crc, true);
  view.setUint32(20, entry.size, true);
  view.setUint32(24, entry.size, true);
  view.setUint16(28, entry.name.length, true);
  view.setUint16(30, extraLength, true);
  // Comment length, disk number, and internal and external attributes are 0.
  view.setUint32(42, zip64 ? MAX_32 : entry.offset, true);
  header.set(entry.name, 46);
  if (zip64) {
    const extra = 46 + entry.name.length;
    view.setUint16(extra, ZIP64_EXTRA_FIELD, true);
    view.setUint16(extra + 2, 8, true);
    view.setBigUint64(extra + 4, BigInt(entry.offset), true);
  }
  return { header, zip64 };
}

function endRecords({ count, centralOffset, centralSize, zip64 }) {
  const records = [];
  if (zip64) {
    const record = new Uint8Array(56);
    const view = new DataView(record.buffer);
    view.setUint32(0, ZIP64_END_OF_CENTRAL_DIRECTORY, true);
    view.setBigUint64(4, 44n, true); // size of the rest of this record
    view.setUint16(12, VERSION_ZIP64, true);
    view.setUint16(14, VERSION_ZIP64, true);
    view.setBigUint64(24, BigInt(count), true);
    view.setBigUint64(32, BigInt(count), true);
    view.setBigUint64(40, BigInt(centralSize), true);
    view.setBigUint64(48, BigInt(centralOffset), true);

    const locator = new Uint8Array(20);
    const locatorView = new DataView(locator.buffer);
    locatorView.setUint32(0, ZIP64_END_LOCATOR, true);
    locatorView.setBigUint64(8, BigInt(centralOffset + centralSize), true);
    locatorView.setUint32(16, 1, true); // total number of disks
    records.push(record, locator);
  }

  const end = new Uint8Array(22);
  const view = new DataView(end.buffer);
  view.setUint32(0, END_OF_CENTRAL_DIRECTORY, true);
  view.setUint16(8, Math.min(count, MAX_16), true);
  view.setUint16(10, Math.min(count, MAX_16), true);
  view.setUint32(12, Math.min(centralSize, MAX_32), true);
  view.setUint32(16, zip64 ? MAX_32 : centralOffset, true);
  records.push(end);
  return records;
}

// Builds a ZIP Blob from `entries` ([{ name, data }], where data is a Blob or
// bytes). `onProgress({ processedBytes, totalBytes })` reports checksumming,
// which is the only slow part. `forceZip64` writes ZIP64 records even for a
// small archive, to test them.
export async function createZip(entries, { date = new Date(), onProgress, forceZip64 = false } = {}) {
  const encoder = new TextEncoder();
  const names = uniqueEntryNames(entries.map(({ name }) => name));
  const files = entries.map(({ data }, index) => ({
    name: encoder.encode(names[index]),
    blob: toBlob(data),
  }));
  const totalBytes = files.reduce((total, { blob }) => total + blob.size, 0);
  let processedBytes = 0;
  onProgress?.({ processedBytes, totalBytes });

  const stamp = dosDateTime(date);
  const parts = [];
  const written = [];
  let offset = 0;
  for (const { name, blob } of files) {
    if (blob.size >= MAX_32) throw new Error("A file is too large to add to a ZIP archive.");
    const crc = await blobCrc32(blob, (bytes) => {
      processedBytes += bytes;
      onProgress?.({ processedBytes, totalBytes });
    });
    const entry = { name, crc, size: blob.size, offset };
    const header = localHeader(entry, stamp);
    parts.push(header, blob);
    written.push(entry);
    offset += header.length + blob.size;
  }

  const centralOffset = offset;
  let centralSize = 0;
  let zip64 = forceZip64 || written.length >= MAX_16;
  for (const entry of written) {
    const central = centralHeader(entry, stamp, forceZip64);
    parts.push(central.header);
    centralSize += central.header.length;
    zip64 ||= central.zip64;
  }
  zip64 ||= centralOffset >= MAX_32 || centralSize >= MAX_32;
  parts.push(...endRecords({ count: written.length, centralOffset, centralSize, zip64 }));
  return new Blob(parts, { type: "application/zip" });
}
