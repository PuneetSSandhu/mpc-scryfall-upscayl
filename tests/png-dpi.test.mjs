import assert from "node:assert/strict";
import test from "node:test";
import { deflateSync } from "node:zlib";

import { crc32, readPngChunks, setPngDpi } from "../docs/png-dpi.mjs";

function chunk(type, payload) {
  const bytes = Buffer.alloc(12 + payload.length);
  bytes.writeUInt32BE(payload.length, 0);
  bytes.write(type, 4, "latin1");
  Buffer.from(payload).copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, 8 + payload.length)), 8 + payload.length);
  return bytes;
}

function onePixelPng(extraChunks = []) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return new Uint8Array(Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    ...extraChunks,
    chunk("IDAT", deflateSync(Buffer.from([0, 10, 20, 30, 255]))),
    chunk("IEND", Buffer.alloc(0)),
  ]));
}

function physical(bytes) {
  const found = readPngChunks(bytes).filter(({ type }) => type === "pHYs");
  assert.equal(found.length, 1);
  const view = new DataView(found[0].data.buffer, found[0].data.byteOffset, 9);
  return { x: view.getUint32(0), y: view.getUint32(4), unit: view.getUint8(8) };
}

test("computes the standard PNG CRC", () => {
  assert.equal(crc32(new TextEncoder().encode("IEND")), 0xae426082);
});

test("adds a pHYs chunk directly after the header", () => {
  const output = setPngDpi(onePixelPng(), 600);
  const chunks = readPngChunks(output);
  assert.deepEqual(chunks.map(({ type }) => type), ["IHDR", "pHYs", "IDAT", "IEND"]);
  assert.deepEqual(physical(output), { x: 23622, y: 23622, unit: 1 });
  const pHYs = chunks[1];
  const storedCrc = new DataView(output.buffer).getUint32(pHYs.end - 4);
  assert.equal(storedCrc, crc32(output.subarray(pHYs.start + 4, pHYs.end - 4)));
});

test("replaces an existing resolution instead of adding a second one", () => {
  const old = new Uint8Array(9);
  new DataView(old.buffer).setUint32(0, 2835);
  new DataView(old.buffer).setUint32(4, 2835);
  old[8] = 1;
  const output = setPngDpi(onePixelPng([chunk("pHYs", old)]), 1200);
  assert.deepEqual(physical(output), { x: 47244, y: 47244, unit: 1 });
  assert.deepEqual(readPngChunks(output).map(({ type }) => type), ["IHDR", "pHYs", "IDAT", "IEND"]);
});

test("rejects data that is not a PNG", () => {
  assert.throws(() => setPngDpi(new Uint8Array(20), 600), /not a PNG/);
});
