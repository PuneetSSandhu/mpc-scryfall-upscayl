import assert from "node:assert/strict";
import test from "node:test";

import { crc32 as pngCrc32 } from "../docs/png-dpi.mjs";
import { crc32, createZip, dosDateTime, uniqueEntryNames } from "../docs/zip-writer.mjs";

// A minimal reader, independent of the writer: follows the end records (and
// ZIP64 records when present) to the central directory, then checks each
// entry's local header against it.
function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50);
  let count = view.getUint16(end + 10, true);
  let centralSize = view.getUint32(end + 12, true);
  let centralOffset = view.getUint32(end + 16, true);
  let zip64 = false;
  if (centralOffset === 0xffffffff) {
    zip64 = true;
    const locator = end - 20;
    assert.equal(view.getUint32(locator, true), 0x07064b50);
    const record = Number(view.getBigUint64(locator + 8, true));
    assert.equal(view.getUint32(record, true), 0x06064b50);
    count = Number(view.getBigUint64(record + 32, true));
    centralSize = Number(view.getBigUint64(record + 40, true));
    centralOffset = Number(view.getBigUint64(record + 48, true));
  }

  const entries = [];
  let position = centralOffset;
  for (let index = 0; index < count; index += 1) {
    assert.equal(view.getUint32(position, true), 0x02014b50);
    const nameLength = view.getUint16(position + 28, true);
    const extraLength = view.getUint16(position + 30, true);
    const commentLength = view.getUint16(position + 32, true);
    const size = view.getUint32(position + 24, true);
    let offset = view.getUint32(position + 42, true);
    if (offset === 0xffffffff) {
      const extra = position + 46 + nameLength;
      assert.equal(view.getUint16(extra, true), 0x0001);
      offset = Number(view.getBigUint64(extra + 4, true));
    }
    const entry = {
      name: new TextDecoder().decode(bytes.subarray(position + 46, position + 46 + nameLength)),
      flags: view.getUint16(position + 8, true),
      method: view.getUint16(position + 10, true),
      time: view.getUint16(position + 12, true),
      date: view.getUint16(position + 14, true),
      crc: view.getUint32(position + 16, true),
      compressedSize: view.getUint32(position + 20, true),
      externalAttributes: view.getUint32(position + 38, true),
    };

    assert.equal(view.getUint32(offset, true), 0x04034b50);
    assert.equal(view.getUint32(offset + 14, true), entry.crc);
    assert.equal(view.getUint32(offset + 22, true), size);
    const localNameLength = view.getUint16(offset + 26, true);
    const localExtraLength = view.getUint16(offset + 28, true);
    assert.equal(
      new TextDecoder().decode(bytes.subarray(offset + 30, offset + 30 + localNameLength)),
      entry.name,
    );
    const dataStart = offset + 30 + localNameLength + localExtraLength;
    entry.data = bytes.slice(dataStart, dataStart + size);
    entries.push(entry);
    position += 46 + nameLength + extraLength + commentLength;
  }
  assert.equal(position, centralOffset + centralSize);
  return { entries, zip64 };
}

async function zipBytes(entries, options) {
  return new Uint8Array(await (await createZip(entries, options)).arrayBuffer());
}

function pseudoRandomBytes(length, seed = 1) {
  const bytes = new Uint8Array(length);
  let state = seed;
  for (let index = 0; index < length; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    bytes[index] = state >>> 24;
  }
  return bytes;
}

test("computes standard CRC-32 checksums, also across chunks", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
  const bytes = pseudoRandomBytes(100003);
  assert.equal(crc32(bytes), pngCrc32(bytes));
  for (const split of [1, 7, 8, 9, 4096, 99999]) {
    assert.equal(crc32(bytes.subarray(split), crc32(bytes.subarray(0, split))), crc32(bytes));
  }
});

test("stores each file unchanged with a UTF-8 name, checksum and date", async () => {
  const files = [
    { name: "Lim-Dûl the Necromancer#5ED#151#600dpi-ai.png", data: pseudoRandomBytes(5000, 2) },
    { name: "Æther Vial#DST#91#600dpi-ai.png", data: new Blob([pseudoRandomBytes(70000, 3)]) },
    { name: "empty.png", data: new Uint8Array(0) },
  ];
  const date = new Date(2026, 11, 16, 15, 42, 11);
  const { entries, zip64 } = readZip(await zipBytes(files, { date }));
  assert.equal(zip64, false);
  assert.deepEqual(entries.map(({ name }) => name), files.map(({ name }) => name));
  const stamp = dosDateTime(date);
  for (const [index, entry] of entries.entries()) {
    const expected = files[index].data instanceof Blob
      ? new Uint8Array(await files[index].data.arrayBuffer())
      : files[index].data;
    assert.deepEqual(entry.data, expected);
    assert.equal(entry.crc, crc32(expected));
    assert.equal(entry.method, 0);
    assert.equal(entry.compressedSize, expected.length);
    assert.equal(entry.flags & 0x0800, 0x0800);
    assert.equal(entry.externalAttributes, 0);
    assert.equal(entry.time, stamp.time);
    assert.equal(entry.date, stamp.date);
  }
});

test("writes MS-DOS timestamps", () => {
  // 2026-12-16 15:42:11 → year 46 since 1980, seconds stored halved.
  assert.deepEqual(dosDateTime(new Date(2026, 11, 16, 15, 42, 11)), {
    time: (15 << 11) | (42 << 5) | 5,
    date: (46 << 9) | (12 << 5) | 16,
  });
  assert.equal(dosDateTime(new Date(1970, 0, 1)).date >> 9, 0);
});

test("ZIP64 records lead readers to the same entries", async () => {
  const files = [
    { name: "a.png", data: pseudoRandomBytes(1234, 4) },
    { name: "b.png", data: pseudoRandomBytes(4321, 5) },
  ];
  const { entries, zip64 } = readZip(await zipBytes(files, { forceZip64: true }));
  assert.equal(zip64, true);
  assert.deepEqual(entries.map(({ name }) => name), ["a.png", "b.png"]);
  assert.deepEqual(entries[1].data, files[1].data);
});

test("gives repeated names a numbered suffix, ignoring case", async () => {
  assert.deepEqual(
    uniqueEntryNames(["Card.png", "card.png", "Card.png", "Card (2).png", "notes"]),
    ["Card.png", "card (2).png", "Card (3).png", "Card (2) (2).png", "notes"],
  );
  const { entries } = readZip(await zipBytes([
    { name: "x.png", data: new Uint8Array([1]) },
    { name: "x.png", data: new Uint8Array([2]) },
  ]));
  assert.deepEqual(entries.map(({ name }) => name), ["x.png", "x (2).png"]);
  assert.deepEqual(entries.map(({ data }) => data[0]), [1, 2]);
});

test("reports checksum progress up to the total size", async () => {
  const progress = [];
  const blob = new Blob([pseudoRandomBytes(300000, 6)]);
  const files = [{ name: "a.png", data: blob }, { name: "b.png", data: new Uint8Array(10) }];
  await createZip(files, { onProgress: (step) => progress.push(step) });
  assert.deepEqual(progress[0], { processedBytes: 0, totalBytes: 300010 });
  assert.deepEqual(progress.at(-1), { processedBytes: 300010, totalBytes: 300010 });
  // The same Blob again uses its cached checksum and still reports its bytes.
  const again = [];
  await createZip([{ name: "a.png", data: blob }], { onProgress: (step) => again.push(step) });
  assert.deepEqual(again.at(-1), { processedBytes: 300000, totalBytes: 300000 });
});

test("an empty archive is just the end record", async () => {
  const bytes = await zipBytes([]);
  assert.equal(bytes.length, 22);
  assert.deepEqual(readZip(bytes).entries, []);
});
